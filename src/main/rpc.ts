import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { DiagnosticLineBuffer } from './diagnostics';
import type { DiagnosticInput } from '../shared/diagnostics';

export interface RpcRequest { id: number | string; method: string; params?: unknown }
type RequestContext = Pick<DiagnosticInput, 'method' | 'requestId' | 'threadId' | 'turnId' | 'model'>;
type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: NodeJS.Timeout; context: RequestContext };

function requestContext(id: number, method: string, params: unknown): RequestContext {
  const value = params && typeof params === 'object' ? params as Record<string, unknown> : {};
  return { method, requestId: String(id), ...(typeof value.threadId === 'string' ? { threadId: value.threadId } : {}), ...(typeof value.turnId === 'string' ? { turnId: value.turnId } : {}), ...(typeof value.model === 'string' ? { model: value.model } : {}) };
}

/** The Codex app-server wire format is newline-delimited JSON-RPC without `jsonrpc`. */
export class CodexRpc extends EventEmitter {
  private process: ChildProcessWithoutNullStreams | null = null;
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private readyPromise: Promise<void> | null = null;
  private initialized = false;

  constructor(private readonly binary: string, private readonly args: string[], private readonly env: NodeJS.ProcessEnv) { super(); }
  get hasPendingRequests(): boolean { return this.pending.size > 0; }
  get connected(): boolean { return this.initialized && Boolean(this.process?.stdin.writable) && !this.process?.killed; }

  async start(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    const launch = this.launch(); this.readyPromise = launch;
    try { await launch; } catch (error) { if (this.readyPromise === launch) this.readyPromise = null; throw error; }
  }

  private diagnostic(input: DiagnosticInput): void { this.emit('diagnostic', input); }

  private async launch(): Promise<void> {
    const child = spawn(this.binary, this.args, { env: this.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.process = child; this.initialized = false;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => { if (this.process === child) this.receive(line); });
    const stderr = new DiagnosticLineBuffer(line => this.emit('stderr', line), { maxLineLength: 8192 });
    child.stderr.on('data', data => stderr.push(data));
    child.stderr.once('end', () => stderr.flush());
    child.stdin.on('error', error => { if (this.process === child) this.fail(error, child); });
    child.on('error', error => { if (this.process === child) this.fail(error, child); });
    child.on('exit', (code, signal) => { if (this.process === child) this.fail(new Error(`Codex app-server exited (${code ?? signal ?? 'unknown'})`), child); });
    child.once('close', () => { stderr.flush(); lines.close(); });
    try {
      await this.request('initialize', { clientInfo: { name: 'c0dex', title: 'C0dex', version: '0.1.19' }, capabilities: null });
      if (this.process !== child) throw new Error('Codex app-server stopped during initialization');
      this.notify('initialized', {});
      this.initialized = true;
      this.emit('ready');
    } catch (error) {
      if (this.process === child) this.fail(error instanceof Error ? error : new Error(String(error)), child);
      throw error;
    }
  }

  private rejectRequest(id: number, error: Error): void {
    const pending = this.pending.get(id); if (!pending) return;
    clearTimeout(pending.timer); this.pending.delete(id);
    this.diagnostic({ source: 'rpc', level: 'error', message: 'Codex app-server request failed', details: error.message, ...pending.context });
    pending.reject(error);
  }

  private fail(error: Error, child: ChildProcessWithoutNullStreams): void {
    if (this.process !== child) return;
    this.process = null; this.initialized = false; this.readyPromise = null;
    this.diagnostic({ source: 'core', level: 'error', message: 'Codex app-server disconnected', details: error.message });
    for (const id of this.pending.keys()) this.rejectRequest(id, error);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      const deadline = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 5000);
      deadline.unref(); child.once('close', () => clearTimeout(deadline));
    }
    this.emit('disconnected', error.message);
  }

  private receive(line: string): void {
    let value: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid envelope');
      value = parsed as Record<string, unknown>;
    } catch {
      // Invalid stdout can contain echoed prompts, attachments or credentials.
      this.diagnostic({ source: 'rpc', level: 'warn', message: 'Invalid app-server message omitted', details: `Invalid protocol line (${Buffer.byteLength(line)} bytes); content was not recorded.` });
      return;
    }
    if (value.id !== undefined && typeof value.method === 'string') {
      this.emit('serverRequest', { id: value.id, method: value.method, params: value.params ?? {} });
      return;
    }
    if (value.id !== undefined) {
      const id = Number(value.id); const pending = this.pending.get(id);
      if (!pending) return;
      if (value.error) this.rejectRequest(id, new Error(JSON.stringify(value.error)));
      else { clearTimeout(pending.timer); this.pending.delete(id); pending.resolve(value.result); }
      return;
    }
    if (typeof value.method === 'string') this.emit('notification', { method: value.method, params: value.params ?? {} });
  }

  request(method: string, params: unknown = {}, timeoutMs = 300_000): Promise<any> {
    const id = ++this.sequence; const context = requestContext(id, method, params);
    return new Promise((resolve, reject) => {
      if (!this.process?.stdin.writable) {
        const error = new Error('Codex app-server is not connected');
        this.diagnostic({ source: 'rpc', level: 'error', message: 'Codex app-server request failed', details: error.message, ...context });
        reject(error); return;
      }
      const timer = setTimeout(() => this.rejectRequest(id, new Error(`${method} timed out`)), timeoutMs);
      this.pending.set(id, { resolve, reject, timer, context });
      try {
        this.process.stdin.write(JSON.stringify({ id, method, params }) + '\n', error => { if (error) this.rejectRequest(id, error); });
      } catch (error) { this.rejectRequest(id, error instanceof Error ? error : new Error(String(error))); }
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (!this.process?.stdin.writable) throw new Error('Codex app-server is not connected');
    this.process.stdin.write(JSON.stringify({ method, params }) + '\n');
  }

  respond(id: string | number, result: unknown): void {
    if (!this.process?.stdin.writable) throw new Error('Codex app-server is not connected');
    this.process.stdin.write(JSON.stringify({ id, result }) + '\n');
  }

  async stop(): Promise<void> {
    const child = this.process;
    this.process = null; this.readyPromise = null; this.initialized = false;
    if (!child) return;
    for (const id of this.pending.keys()) this.rejectRequest(id, new Error('Codex app-server stopped'));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { child.kill('SIGKILL'); }, 5000);
      const deadline = setTimeout(() => { cleanup(); reject(new Error('Codex app-server did not stop')); }, 10_000);
      const cleanup = () => { clearTimeout(timeout); clearTimeout(deadline); child.off('close', done); };
      const done = () => { cleanup(); resolve(); };
      child.once('close', done);
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.kill();
    });
  }
}

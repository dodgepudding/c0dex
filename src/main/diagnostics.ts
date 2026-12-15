import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { DiagnosticInput, DiagnosticRecord } from '../shared/diagnostics';
import { classifyDiagnostic } from '../shared/diagnostic-errors';

export { classifyDiagnostic } from '../shared/diagnostic-errors';

const REDACTED = '[REDACTED]';
const OMITTED = '[Content omitted]';
const LOG_NAME = 'c0dex-diagnostics.log';
const sensitiveKey = /^(?:authorization|proxy[-_]?authorization|api[-_]?key|x[-_]?api[-_]?key|(?:access|refresh|id|session|auth)[-_]?token|token|secret|client[-_]?secret|private[-_]?key|key|auth|jwt|password|passwd|credential|credentials|cookie|set[-_]?cookie|signature|sig)$/i;
const contentKey = /^(?:body|requestBody|responseBody|request_body|response_body|prompt|input|messages|content|attachments?|file_data|image_url|input_audio|audio|video|image|transcript|text)$/i;

/** Redact text before storing it; callers must never pass message bodies as log fields. */
export function redactDiagnosticText(value: string, secrets: readonly string[] = []): string {
  let text = value;
  for (const secret of [...new Set(secrets.filter(secret => typeof secret === 'string' && secret.length > 0))].sort((a, b) => b.length - a.length)) {
    let encoded = secret;
    try { encoded = encodeURIComponent(secret); } catch { /* Malformed input must not prevent logging. */ }
    for (const variant of new Set([secret, encoded])) text = text.split(variant).join(REDACTED);
  }
  // Keep the scheme and endpoint useful while excluding credentials in URL userinfo.
  text = text.replace(/\b(https?:\/\/)([^\s/@]+(?::[^\s/@]*)?@)/gi, `$1${REDACTED}@`);
  text = text.replace(/([?&](?:api[-_]?key|key|(?:access|refresh|id|session|auth)[-_]?token|token|auth|authorization|password|secret|client[-_]?secret|credential|signature|sig|code)=)[^\s&#"'<>]*/gi, `$1${REDACTED}`);
  text = text.replace(/\b(Bearer|Basic)\s+[^\s,"'\]}]+/gi, `$1 ${REDACTED}`);
  text = text.replace(/((?:["']?)(?:authorization|proxy[-_]?authorization|x[-_]?api[-_]?key|api[-_]?key|(?:access|refresh|id|session|auth)[-_]?token|token|secret|client[-_]?secret|private[-_]?key|password|passwd|credentials?)(?:["']?)\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;\]}]+)/gi, `$1"${REDACTED}"`);
  // Raw media has no diagnostic value, and can otherwise make logs enormous.
  text = text.replace(/data:[\w.+/-]+(?:;[\w=.+-]+)*;base64,[a-z\d+/=_-]+/gi, '[Media omitted]');
  text = text.replace(/\b[a-z\d+/_-]{256,}={0,2}/gi, '[Encoded content omitted]');
  const home = os.homedir();
  for (const variant of new Set([home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')])) {
    if (variant && variant !== '/') text = text.split(variant).join('~');
  }
  text = text.replace(/\/Users\/[^\s/\\"'<>]+/g, '~').replace(/\/home\/[^\s/\\"'<>]+/g, '~').replace(/[A-Z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s"'<>]+/gi, '~');
  // JSON error envelopes can include request bodies. Remove their content structurally.
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { return JSON.stringify(redactValue(JSON.parse(trimmed), secrets, new WeakSet(), 0)); } catch { /* Partial stderr JSON is handled by textual redaction. */ }
  }
  // Also cover a body embedded in an Electron error prefix / incomplete JSON.
  text = text.replace(/("(?:body|requestBody|responseBody|prompt|input|messages|content|attachments?|file_data|image_url|input_audio|audio|video|image|transcript|text)"\s*:\s*)("(?:\\.|[^"\\])*"|\[[^\r\n]*|\{[^\r\n]*)/gi, `$1"${OMITTED}"`);
  return text;
}

function redactValue(value: unknown, secrets: readonly string[], seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') return redactDiagnosticText(value, secrets);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === undefined) return undefined;
  if (typeof value !== 'object') return String(value);
  if (depth > 15) return '[Depth omitted]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) return { name: value.name, message: redactDiagnosticText(value.message, secrets), stack: value.stack ? redactDiagnosticText(value.stack, secrets) : undefined };
  if (Array.isArray(value)) return value.slice(0, 10_000).map(item => redactValue(item, secrets, seen, depth + 1));
  const result: Record<string, unknown> = {};
  const media = 'type' in value && typeof value.type === 'string' && /(?:image|audio|video|file)/i.test(value.type);
  for (const [key, child] of Object.entries(value).slice(0, 2_000)) result[key] = sensitiveKey.test(key) ? REDACTED : contentKey.test(key) || (media && /^(?:data|bytes|buffer|url|path)$/i.test(key)) ? OMITTED : redactValue(child, secrets, seen, depth + 1);
  return result;
}

export function redactDiagnostics(value: unknown, secrets: readonly string[] = []): unknown {
  return redactValue(value, secrets, new WeakSet(), 0);
}

export interface DiagnosticStoreOptions {
  secrets?: () => string[];
  maxBytes?: number;
  maxFiles?: number;
  maxEntries?: number;
  onRecord?: (record: DiagnosticRecord) => void;
}

/** Bounded local JSONL logs. Filesystem failures are reported in memory, never thrown. */
export class DiagnosticStore {
  readonly directory: string;
  private readonly options: DiagnosticStoreOptions;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly maxEntries: number;
  private readonly memory: DiagnosticRecord[] = [];
  private lastStorageError?: string;
  private ready = false;

  constructor(directory: string, options: DiagnosticStoreOptions = {}) {
    this.directory = directory; this.options = options;
    this.maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes! > 0 ? Math.max(512, Math.min(16 * 1024 * 1024, Math.floor(options.maxBytes!))) : 1024 * 1024;
    this.maxFiles = Math.max(1, Math.min(20, Math.floor(options.maxFiles || 5)));
    this.maxEntries = Math.max(1, Math.min(10_000, Math.floor(options.maxEntries || 500)));
    try {
      if (fs.existsSync(directory) && fs.lstatSync(directory).isSymbolicLink()) throw new Error('Diagnostic directory must not be a symbolic link');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
      this.ready = true;
      this.memory.push(...this.readLogs().slice(-this.maxEntries));
    } catch (error) { this.storageFailure(error); }
  }

  get storageError(): string | undefined { return this.lastStorageError; }
  get entries(): DiagnosticRecord[] { return this.records(); }
  records(): DiagnosticRecord[] { return this.memory.map(record => redactDiagnostics(record, this.secrets()) as DiagnosticRecord); }

  record(input: DiagnosticInput): DiagnosticRecord {
    const secrets = this.secrets();
    const classification = classifyDiagnostic(input);
    const clean = (value: string | undefined, max: number): string | undefined => value === undefined ? undefined : redactDiagnosticText(String(value), secrets).slice(0, max);
    const record: DiagnosticRecord = {
      id: randomUUID(), at: new Date().toISOString(),
      level: ['info', 'warn', 'error'].includes(input.level) ? input.level : 'error',
      source: ['app', 'core', 'rpc', 'http', 'renderer', 'recovery'].includes(input.source) ? input.source : 'app',
      message: clean(input.message, 12_000) || 'Unknown error',
      ...classification,
    };
    for (const key of ['details', 'method', 'requestId', 'providerId', 'model', 'threadId', 'turnId'] as const) {
      const text = clean(input[key], key === 'details' ? 24_000 : 256);
      if (text !== undefined) record[key] = text;
    }
    if (Number.isInteger(input.httpStatus) && input.httpStatus! >= 100 && input.httpStatus! <= 599) record.httpStatus = input.httpStatus;
    this.push(record);
    try {
      if (!this.ready) {
        fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        if (fs.lstatSync(this.directory).isSymbolicLink()) throw new Error('Diagnostic directory must not be a symbolic link');
        fs.chmodSync(this.directory, 0o700); this.ready = true;
      }
      this.append(record);
      this.lastStorageError = undefined;
    } catch (error) { this.ready = false; this.storageFailure(error); }
    try { this.options.onRecord?.({ ...record }); } catch { /* Diagnostics must not affect the operation being recorded. */ }
    return { ...record };
  }

  exportReport(metadata: unknown): string {
    const records = new Map<string, DiagnosticRecord>();
    try { for (const entry of this.readLogs()) records.set(entry.id, entry); } catch (error) { this.storageFailure(error); }
    for (const entry of this.memory) records.set(entry.id, entry);
    return JSON.stringify(redactDiagnostics({
      format: 'c0dex-diagnostics', version: 1, generatedAt: new Date().toISOString(),
      logDirectory: this.directory, metadata, storageError: this.storageError,
      entries: [...records.values()].sort((a, b) => a.at.localeCompare(b.at)),
    }, this.secrets()), null, 2);
  }

  private secrets(): string[] { try { return this.options.secrets?.() || []; } catch { return []; } }
  private file(index: number): string { return path.join(this.directory, index ? `${LOG_NAME}.${index}` : LOG_NAME); }
  private push(record: DiagnosticRecord): void { this.memory.push(record); if (this.memory.length > this.maxEntries) this.memory.splice(0, this.memory.length - this.maxEntries); }
  private storageFailure(error: unknown): void {
    const details = redactDiagnosticText(error instanceof Error ? error.message : String(error), this.secrets()).slice(0, 2_000);
    if (details === this.lastStorageError) return;
    this.lastStorageError = details;
    this.push({ id: randomUUID(), at: new Date().toISOString(), level: 'warn', source: 'app', message: 'Diagnostic log storage is unavailable', details, category: 'configuration', retryable: false });
  }
  private append(record: DiagnosticRecord): void {
    const filename = this.file(0);
    if (fs.existsSync(filename) && fs.lstatSync(filename).isSymbolicLink()) throw new Error('Diagnostic log must not be a symbolic link');
    const diskRecord = { ...record };
    let line = `${JSON.stringify(diskRecord)}\n`;
    if (Buffer.byteLength(line) > this.maxBytes) {
      delete diskRecord.details;
      for (const key of ['method', 'requestId', 'providerId', 'model', 'threadId', 'turnId'] as const) if (diskRecord[key]) diskRecord[key] = diskRecord[key]!.slice(0, 64);
      while (Buffer.byteLength(`${JSON.stringify(diskRecord)}\n`) > this.maxBytes && diskRecord.message.length > 41) diskRecord.message = diskRecord.message.slice(0, Math.max(40, Math.floor(diskRecord.message.length / 2))) + '…';
      for (const key of ['method', 'requestId', 'providerId', 'model', 'threadId', 'turnId'] as const) if (Buffer.byteLength(`${JSON.stringify(diskRecord)}\n`) > this.maxBytes) delete diskRecord[key];
      line = `${JSON.stringify(diskRecord)}\n`;
    }
    const size = fs.existsSync(filename) ? fs.statSync(filename).size : 0;
    let incompleteTail = false;
    if (size) {
      const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try { const last = Buffer.alloc(1); fs.readSync(descriptor, last, 0, 1, size - 1); incompleteTail = last[0] !== 10; } finally { fs.closeSync(descriptor); }
    }
    if (size && size + Buffer.byteLength(line) + (incompleteTail ? 1 : 0) > this.maxBytes) {
      if (this.maxFiles === 1) fs.unlinkSync(filename);
      else {
        fs.rmSync(this.file(this.maxFiles - 1), { force: true });
        for (let i = this.maxFiles - 2; i >= 0; i--) if (fs.existsSync(this.file(i))) fs.renameSync(this.file(i), this.file(i + 1));
      }
      incompleteTail = false;
    }
    const descriptor = fs.openSync(filename, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
    try { fs.fchmodSync(descriptor, 0o600); fs.writeFileSync(descriptor, `${incompleteTail ? '\n' : ''}${line}`, 'utf8'); } finally { fs.closeSync(descriptor); }
  }
  private readLogs(): DiagnosticRecord[] {
    const records: DiagnosticRecord[] = [];
    for (let index = this.maxFiles - 1; index >= 0; index--) {
      const filename = this.file(index);
      if (!fs.existsSync(filename)) continue;
      if (fs.lstatSync(filename).isSymbolicLink()) throw new Error('Diagnostic log must not be a symbolic link');
      fs.chmodSync(filename, 0o600);
      const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      let text: string;
      try {
        const size = fs.fstatSync(descriptor).size;
        const length = Math.min(size, this.maxBytes);
        const buffer = Buffer.alloc(length);
        fs.readSync(descriptor, buffer, 0, length, Math.max(0, size - length));
        text = buffer.toString('utf8');
        if (size > length) text = text.slice(text.indexOf('\n') + 1);
      } finally { fs.closeSync(descriptor); }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.id !== 'string' || typeof parsed.at !== 'string' || typeof parsed.message !== 'string') continue;
          const clean = redactDiagnostics(parsed, this.secrets()) as DiagnosticRecord;
          const classification = classifyDiagnostic(clean);
          records.push({ ...clean, category: classification.category, retryable: classification.retryable });
        } catch { /* Ignore a partial final record left by a crash. */ }
      }
    }
    return records;
  }
}

/** Buffer stderr until newline so credentials split across process chunks are never persisted. */
export class DiagnosticLineBuffer {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private oversized = false;
  private readonly maxLineLength: number;
  constructor(private readonly onLine: (line: string) => void, options: { maxLineLength?: number } = {}) {
    this.maxLineLength = Math.max(1, options.maxLineLength ?? 8192);
  }
  push(chunk: string | Buffer): void { this.consume(typeof chunk === 'string' ? chunk : this.decoder.write(chunk)); }
  flush(): void {
    this.consume(this.decoder.end());
    if (this.oversized) this.emit('[Diagnostic line omitted: exceeds size limit]');
    else if (this.pending.trim()) this.emit(this.pending.replace(/\r$/, ''));
    this.pending = ''; this.oversized = false;
  }
  private consume(text: string): void {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '\n') continue;
      this.add(text.slice(start, i));
      if (this.oversized) this.emit('[Diagnostic line omitted: exceeds size limit]');
      else if (this.pending.trim()) this.emit(this.pending.replace(/\r$/, ''));
      this.pending = ''; this.oversized = false; start = i + 1;
    }
    this.add(text.slice(start));
  }
  private add(text: string): void {
    if (this.oversized) return;
    if (this.pending.length + text.length > this.maxLineLength) { this.pending = ''; this.oversized = true; }
    else this.pending += text;
  }
  private emit(line: string): void { try { this.onLine(line); } catch { /* Logging must never terminate the child process. */ } }
}

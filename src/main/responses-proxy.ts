import http from 'node:http';
import https from 'node:https';
import { randomBytes, randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { DiagnosticInput } from '../shared/diagnostics';

const MAX_REQUEST_BYTES = 512 * 1024 * 1024;
const MAX_MODEL_PREFIX_BYTES = 64 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;
const MAX_SSE_EVENT_LENGTH = 64 * 1024;

function visibleEndpoint(endpoint: URL): string {
  const value = new URL(endpoint); value.username = ''; value.password = ''; value.search = ''; value.hash = ''; return value.toString();
}

/** Extract a top-level model without retaining a large request or inspecting nested content. */
function modelFromPrefix(prefix: string): string | undefined {
  let depth = 0; let key: string | undefined; let expectingKey = false;
  for (let i = 0; i < prefix.length; i++) {
    const char = prefix[i];
    if (char === '"') {
      let end = i + 1;
      for (; end < prefix.length; end++) { if (prefix[end] === '\\') { end++; continue; } if (prefix[end] === '"') break; }
      if (end >= prefix.length) return undefined;
      if (depth === 1) {
        if (expectingKey) { try { key = JSON.parse(prefix.slice(i, end + 1)); } catch { return undefined; } expectingKey = false; }
        else if (key === 'model') { try { const model: unknown = JSON.parse(prefix.slice(i, end + 1)); return typeof model === 'string' ? model : undefined; } catch { return undefined; } }
      }
      i = end; continue;
    }
    if (char === '{' || char === '[') { depth++; if (depth === 1 && char === '{') expectingKey = true; }
    if (char === '}' || char === ']') depth--;
    if (char === ',' && depth === 1) { expectingKey = true; key = undefined; }
    if (char === ':' && key === 'model') {
      let next = i + 1; while (/\s/.test(prefix[next] ?? '') && next < prefix.length) next++;
      if (next < prefix.length && prefix[next] !== '"') key = undefined;
    }
  }
  return undefined;
}

/** Observes only explicit error events while leaving all response bytes untouched. */
class StreamErrorObserver {
  private decoder = new StringDecoder('utf8');
  private buffer = '';
  private data: string[] = [];
  private length = 0;
  private omitted = false;
  constructor(private readonly onError: (detail: string) => void) {}
  push(chunk: Buffer): void {
    const value = this.decoder.write(chunk);
    for (let offset = 0; offset < value.length;) {
      const newline = value.indexOf('\n', offset); const end = newline === -1 ? value.length : newline;
      if (!this.omitted) {
        if (this.buffer.length + end - offset > MAX_SSE_EVENT_LENGTH) { this.omitted = true; this.buffer = ''; this.data = []; }
        else this.buffer += value.slice(offset, end);
      }
      if (newline === -1) break;
      if (this.omitted) { this.omitted = false; this.buffer = ''; this.data = []; this.length = MAX_SSE_EVENT_LENGTH; }
      else { this.line(this.buffer.replace(/\r$/, '')); this.buffer = ''; }
      offset = newline + 1;
    }
  }
  flush(): void { const rest = this.decoder.end(); if (rest) this.push(Buffer.from(rest)); if (this.buffer) this.line(this.buffer); this.line(''); }
  private line(line: string): void {
    if (!line) {
      if (this.length < MAX_SSE_EVENT_LENGTH && this.data.length) {
        try {
          const value = JSON.parse(this.data.join('\n')) as Record<string, any>;
          const error = value.error ?? value.response?.error;
          if (error || value.type === 'error' || value.type === 'response.failed' || value.type === 'response.incomplete') this.onError(JSON.stringify(error ?? { type: value.type, message: 'The API returned a failed response.' }));
        } catch { /* Invalid or non-JSON events remain available to the core unchanged. */ }
      }
      this.data = []; this.length = 0; return;
    }
    if (line.startsWith('data:')) {
      this.length += line.length;
      if (this.length < MAX_SSE_EVENT_LENGTH) this.data.push(line.slice(5).trimStart());
      else this.data = [];
    }
  }
}

/** Authenticated loopback bridge for diagnostics; successful Responses bytes pass through unchanged. */
export class ResponsesProxyServer {
  private server: http.Server | null = null;
  private origin = '';
  private controllers = new Set<AbortController>();
  private responses = new Set<http.ServerResponse>();
  private readonly token = randomBytes(32).toString('hex');
  constructor(private readonly getBaseUrl: () => string, private readonly getApiKey: () => string | null, private readonly onDiagnostic?: (input: DiagnosticInput) => void) {}
  get baseUrl(): string { return this.origin; }
  get apiKey(): string { return this.token; }

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;
    const server = http.createServer((req, res) => this.handle(req, res)); this.server = server;
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('Unable to start Responses diagnostics proxy');
      this.origin = `http://127.0.0.1:${address.port}/v1`; return this.origin;
    } catch (error) { this.server = null; server.close(); throw error; }
  }

  async stop(): Promise<void> {
    const server = this.server; this.server = null; this.origin = '';
    for (const controller of this.controllers) controller.abort(); this.controllers.clear();
    for (const response of this.responses) response.destroy(); this.responses.clear();
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.headers.authorization !== `Bearer ${this.token}`) { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Unauthorized local Responses request' } })); return; }
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method !== 'POST' || !['/v1/responses', '/responses', '/v1/responses/compact', '/responses/compact'].includes(pathname)) { res.writeHead(404); res.end(); return; }
    const localRequestId = `c0dex-${randomUUID()}`; res.setHeader('x-c0dex-request-id', localRequestId);
    let endpoint: URL;
    try {
      endpoint = new URL(this.getBaseUrl());
      if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('The API address must use HTTP or HTTPS');
      endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + (pathname.endsWith('/compact') ? '/responses/compact' : '/responses');
      endpoint.username = ''; endpoint.password = ''; endpoint.hash = '';
    } catch (error) {
      this.onDiagnostic?.({ source: 'http', level: 'error', message: 'Invalid Responses API address', details: error instanceof Error ? error.message : 'Invalid API address', requestId: localRequestId, method: 'POST /responses' });
      res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Invalid Responses API address' } })); return;
    }
    const controller = new AbortController(); this.controllers.add(controller); this.responses.add(res);
    let requestId = localRequestId; let model: string | undefined; let prefix: Buffer[] = []; let prefixBytes = 0; let requestBytes = 0;
    let httpStatus: number | undefined; let reported = false; let timedOut = false;
    const method = pathname.endsWith('/compact') ? 'POST /responses/compact' : 'POST /responses';
    const report = (message: string, details: string) => {
      if (reported) return; reported = true;
      const boundedDetails = Buffer.byteLength(details) > MAX_ERROR_BYTES + 256 ? '[Error detail omitted: exceeds 16 KB size limit]' : details;
      this.onDiagnostic?.({ source: 'http', level: 'error', message, details: `POST ${visibleEndpoint(endpoint)}\nBridge request: ${localRequestId}\n${boundedDetails}`, method, requestId, ...(model ? { model } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}) });
    };
    const cleanup = () => { this.controllers.delete(controller); this.responses.delete(res); prefix = []; };
    res.once('close', () => { if (!res.writableEnded) controller.abort(); cleanup(); });
    req.once('aborted', () => controller.abort());
    req.once('error', () => { controller.abort(); if (!res.destroyed) res.destroy(); cleanup(); });
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: endpoint.host };
    for (const name of ['authorization', 'connection', 'transfer-encoding', 'proxy-authorization']) delete headers[name];
    let upstream: http.ClientRequest;
    try {
      const key = this.getApiKey(); if (key) headers.authorization = `Bearer ${key}`;
      upstream = (endpoint.protocol === 'https:' ? https : http).request(endpoint, { method: 'POST', headers, signal: controller.signal });
    }
    catch (error) { report('Responses API request failed', error instanceof Error ? error.message : String(error)); cleanup(); res.writeHead(502); res.end(); return; }
    const fail = (error: Error) => {
      if (controller.signal.aborted && !timedOut) return;
      report(timedOut ? 'Responses API connection timed out' : 'Responses API request failed', `${error.name}: ${error.message}`);
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: timedOut ? 'The Responses API connection timed out.' : error.message, type: 'upstream_error' } })); }
    };
    upstream.once('error', fail);
    upstream.setTimeout(300_000, () => { timedOut = true; controller.abort(); });
    req.on('data', (chunk: Buffer) => {
      requestBytes += chunk.length;
      if (!model && prefixBytes < MAX_MODEL_PREFIX_BYTES) {
        const sample = chunk.subarray(0, MAX_MODEL_PREFIX_BYTES - prefixBytes); prefix.push(sample); prefixBytes += sample.length;
        model = modelFromPrefix(Buffer.concat(prefix).toString('utf8'));
        if (model || prefixBytes === MAX_MODEL_PREFIX_BYTES) prefix = [];
      }
      if (requestBytes > MAX_REQUEST_BYTES && !res.headersSent) {
        report('Responses request exceeds the attachment size limit', 'Request exceeded 512 MB; request content was not recorded.');
        res.writeHead(413, { 'content-type': 'application/json', connection: 'close' }); res.end(JSON.stringify({ error: { message: 'Responses request exceeds the 512 MB limit' } })); controller.abort();
      }
    });
    upstream.once('response', response => {
      httpStatus = response.statusCode ?? 502;
      const remoteRequestId = response.headers['x-request-id'] ?? response.headers['request-id'] ?? response.headers['x-amzn-requestid'];
      requestId = (Array.isArray(remoteRequestId) ? remoteRequestId[0] : remoteRequestId) ?? localRequestId;
      const responseHeaders = { ...response.headers, 'x-request-id': requestId, 'x-c0dex-request-id': localRequestId };
      delete responseHeaders['connection']; delete responseHeaders['transfer-encoding'];
      if (res.destroyed) { response.destroy(); return; }
      res.writeHead(httpStatus, responseHeaders);
      const failed = httpStatus < 200 || httpStatus >= 300;
      const errorBody: Buffer[] = []; let errorBytes = 0; let errorTruncated = false;
      const observer = !failed && String(response.headers['content-type'] ?? '').includes('text/event-stream') ? new StreamErrorObserver(detail => report('Responses API stream failed', detail)) : null;
      response.on('data', (chunk: Buffer) => {
        if (failed) {
          const retained = Math.min(chunk.length, MAX_ERROR_BYTES - errorBytes);
          if (retained > 0) { errorBody.push(chunk.subarray(0, retained)); errorBytes += retained; }
          if (retained < chunk.length) errorTruncated = true;
        } else observer?.push(chunk);
      });
      response.once('end', () => {
        if (failed) report('Responses API returned an HTTP error', `HTTP ${httpStatus} ${response.statusMessage ?? ''}\n${errorTruncated ? '[Error body omitted: exceeds 16 KB size limit]' : Buffer.concat(errorBody).toString('utf8')}`);
        observer?.flush(); cleanup();
      });
      response.once('error', fail);
      response.once('aborted', () => fail(new Error('Responses API connection closed before the response completed')));
      response.pipe(res);
    });
    req.pipe(upstream);
  }
}

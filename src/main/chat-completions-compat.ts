import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DiagnosticInput } from '../shared/diagnostics';

type Json = Record<string, any>;

class CompatibilityUpstreamError extends Error {
  constructor(readonly payload: unknown) {
    const error = payload && typeof payload === 'object' ? payload as Json : {};
    super(typeof error.message === 'string' ? error.message : 'The compatible API returned an error.');
    this.name = 'CompatibilityUpstreamError';
  }
}

function upstreamError(value: Json): unknown {
  if (value.error) return value.error;
  if (value.response?.error) return value.response.error;
  if (value.type === 'error' || value.type === 'response.failed' || value.type === 'response.incomplete') return { message: value.message ?? 'The compatible API returned a failed response.', code: value.code ?? 'upstream_error' };
  return null;
}

function safeEndpoint(value: string): string {
  try { const url = new URL(value); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.toString(); }
  catch { return '[invalid API endpoint]'; }
}

function errorDetails(error: unknown): string {
  if (error instanceof CompatibilityUpstreamError) return JSON.stringify(error.payload);
  if (error instanceof SyntaxError) return 'SyntaxError: The compatible API returned malformed JSON; response content was not recorded.';
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `\n${error.cause.name}: ${error.cause.message}` : '';
    return `${error.name}: ${error.message}${cause}`;
  }
  return String(error);
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content.map(item => item?.text ?? item?.input_text ?? item?.output_text ?? '').join('');
}

async function toChatRequest(value: Json): Promise<Json> {
  const messages: Json[] = [];
  if (value.instructions) messages.push({ role: 'system', content: String(value.instructions) });
  const input = typeof value.input === 'string' ? [{ role: 'user', content: value.input }] : value.input ?? [];
  for (const item of input) {
    if (item.type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: messageText(item.output) });
      continue;
    }
    if (item.type === 'function_call') {
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments ?? '{}' } }] });
      continue;
    }
    const role = item.role ?? (item.type === 'message' ? 'user' : 'user');
    const content = Array.isArray(item.content) ? await Promise.all(item.content.map(async (part: Json) => {
      if (part.type === 'input_image' || part.type === 'image') {
        let url = part.image_url?.url ?? part.image_url;
        if (!url && part.path) {
          const bytes = await fs.readFile(part.path);
          const ext = path.extname(part.path).toLowerCase();
          const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
          url = `data:${mime};base64,${bytes.toString('base64')}`;
        }
        return { type: 'image_url', image_url: { url, detail: part.detail ?? 'auto' } };
      }
      if (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') return { type: 'text', text: String(part.text ?? '') };
      return { type: 'text', text: JSON.stringify(part) };
    })) : item.content;
    messages.push({ role, content: content ?? '' });
  }
  const request: Json = { model: value.model, messages, stream: value.stream !== false, ...(value.stream === false ? {} : { stream_options: { include_usage: true } }) };
  if (Array.isArray(value.tools)) {
    const tools = value.tools.map((tool: Json) => {
      if (tool.type !== 'function') return null;
      const fn = tool.function ?? tool;
      if (typeof fn.name !== 'string' || !fn.name) return null;
      return { type: 'function', function: { name: fn.name, description: fn.description, parameters: fn.parameters ?? fn.input_schema ?? { type: 'object', properties: {} }, ...(fn.strict === undefined ? {} : { strict: fn.strict }) } };
    }).filter(Boolean);
    if (tools.length) request.tools = tools;
  }
  if (value.tool_choice) {
    if (value.tool_choice === 'auto' || value.tool_choice === 'none' || value.tool_choice === 'required') request.tool_choice = value.tool_choice;
    else if (value.tool_choice.type === 'function') request.tool_choice = { type: 'function', function: { name: value.tool_choice.name ?? value.tool_choice.function?.name } };
  }
  for (const key of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'seed']) if (value[key] !== undefined) request[key] = value[key];
  if (value.max_output_tokens !== undefined) request.max_tokens = value.max_output_tokens;
  if (value.text?.format?.type === 'json_object' || value.text?.format?.type === 'json_schema') request.response_format = { type: value.text.format.type, ...(value.text.format.json_schema ? { json_schema: value.text.format.json_schema } : {}) };
  return request;
}

function responseFromChat(chat: Json): Json {
  const choice = chat.choices?.[0] ?? {};
  const output: Json[] = [];
  const message = choice.message ?? {};
  if (message.content) output.push({ id: randomUUID(), type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: messageText(message.content), annotations: [] }] });
  for (const call of message.tool_calls ?? []) output.push({ id: randomUUID(), type: 'function_call', call_id: call.id, name: call.function?.name ?? '', arguments: call.function?.arguments ?? '{}', status: 'completed' });
  return { id: chat.id ?? `resp_${randomUUID()}`, object: 'response', created_at: chat.created ?? Math.floor(Date.now() / 1000), status: 'completed', model: chat.model, output, usage: chat.usage ? { input_tokens: chat.usage.prompt_tokens ?? 0, output_tokens: chat.usage.completion_tokens ?? 0, total_tokens: chat.usage.total_tokens ?? 0 } : null };
}

const streamSequences = new WeakMap<http.ServerResponse, number>();
function writeSse(res: http.ServerResponse, event: string, data: Json): void {
  const sequence = streamSequences.get(res) ?? 0;
  streamSequences.set(res, sequence + 1);
  res.write(`event: ${event}\ndata: ${JSON.stringify({ ...data, sequence_number: sequence })}\n\n`);
}

async function streamChat(upstream: Response, res: http.ServerResponse): Promise<void> {
  if (!upstream.body) throw new Error('The compatible API returned an empty stream.');
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const responseState: { value: Json | null } = { value: null };
  const textState: { value: Json | null } = { value: null };
  let text = '';
  const calls = new Map<number, { item: Json; outputIndex: number }>();
  let outputIndex = 0;
  const ensureResponse = (chunk: Json) => {
    if (responseState.value) return;
    responseState.value = { id: chunk.id ?? `resp_${randomUUID()}`, object: 'response', created_at: chunk.created ?? Math.floor(Date.now() / 1000), status: 'in_progress', model: chunk.model, output: [], usage: null };
    writeSse(res, 'response.created', { type: 'response.created', response: responseState.value });
  };
  const startText = () => {
    if (textState.value) return;
    outputIndex = responseState.value!.output.length;
    textState.value = { id: `msg_${randomUUID()}`, type: 'message', status: 'in_progress', role: 'assistant', content: [] };
    responseState.value!.output.push(textState.value);
    writeSse(res, 'response.output_item.added', { type: 'response.output_item.added', output_index: outputIndex, item: textState.value });
    writeSse(res, 'response.content_part.added', { type: 'response.content_part.added', item_id: textState.value.id, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
  };
  const process = (data: string) => {
    if (!data || data === '[DONE]') return;
    const chunk = JSON.parse(data) as Json;
    const error = upstreamError(chunk); if (error) throw new CompatibilityUpstreamError(error);
    ensureResponse(chunk);
    const choice = chunk.choices?.[0];
    const delta = choice?.delta ?? {};
    if (delta.content) {
      startText(); text += String(delta.content);
      writeSse(res, 'response.output_text.delta', { type: 'response.output_text.delta', item_id: textState.value!.id, output_index: outputIndex, content_index: 0, delta: String(delta.content) });
    }
    for (const callDelta of delta.tool_calls ?? []) {
      const index = callDelta.index ?? 0;
      let entry = calls.get(index);
      if (!entry) {
        const call = { id: `fc_${randomUUID()}`, call_id: callDelta.id ?? `call_${randomUUID()}`, type: 'function_call', status: 'in_progress', name: '', arguments: '' };
        entry = { item: call, outputIndex: responseState.value!.output.length };
        calls.set(index, entry); responseState.value!.output.push(call);
        writeSse(res, 'response.output_item.added', { type: 'response.output_item.added', output_index: entry.outputIndex, item: call });
      }
      const call = entry.item;
      if (callDelta.id) call.call_id = callDelta.id;
      if (callDelta.function?.name) call.name += callDelta.function.name;
      if (callDelta.function?.arguments) {
        call.arguments += callDelta.function.arguments;
        writeSse(res, 'response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: call.id, output_index: entry.outputIndex, delta: callDelta.function.arguments });
      }
    }
    if (chunk.usage) responseState.value!.usage = { input_tokens: chunk.usage.prompt_tokens ?? 0, output_tokens: chunk.usage.completion_tokens ?? 0, total_tokens: chunk.usage.total_tokens ?? 0 };
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? '';
      for (const line of lines) if (line.startsWith('data:')) process(line.slice(5).trim());
      if (done) break;
    }
    if (buffer.startsWith('data:')) process(buffer.slice(5).trim());
    if (!responseState.value) responseState.value = { id: `resp_${randomUUID()}`, object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'in_progress', output: [], usage: null };
    if (textState.value) {
      textState.value.content = [{ type: 'output_text', text, annotations: [] }]; textState.value.status = 'completed';
      writeSse(res, 'response.output_text.done', { type: 'response.output_text.done', item_id: textState.value.id, output_index: outputIndex, content_index: 0, text });
      writeSse(res, 'response.content_part.done', { type: 'response.content_part.done', item_id: textState.value.id, output_index: outputIndex, content_index: 0, part: textState.value.content[0] });
      writeSse(res, 'response.output_item.done', { type: 'response.output_item.done', output_index: outputIndex, item: textState.value });
      outputIndex++;
    }
    for (const { item: call, outputIndex: itemIndex } of calls.values()) {
      call.status = 'completed';
      writeSse(res, 'response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: call.id, output_index: itemIndex, arguments: call.arguments });
      writeSse(res, 'response.output_item.done', { type: 'response.output_item.done', output_index: itemIndex, item: call });
    }
    responseState.value.status = 'completed';
    writeSse(res, 'response.completed', { type: 'response.completed', response: responseState.value });
    res.end();
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
}

export class ChatCompletionsCompatServer {
  private server: http.Server | null = null;
  private origin = '';
  private controllers = new Set<AbortController>();
  private readonly token = randomBytes(32).toString('hex');
  async start(): Promise<string> {
    if (this.server) return this.baseUrl;
    this.server = http.createServer((req, res) => { void this.handle(req, res).catch(error => {
      const detail = error instanceof Error ? error.message : 'Compatibility translation failed';
      if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: detail, type: 'upstream_error' } })); }
      else if (!res.writableEnded) { res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { message: detail, type: 'upstream_error' } })}\n\n`); res.end(); }
    }); });
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject); this.server!.listen(0, '127.0.0.1', resolve); });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('Unable to start local compatibility server');
    this.origin = `http://127.0.0.1:${address.port}/v1`;
    return this.baseUrl;
  }
  get baseUrl(): string { return this.origin; }
  get apiKey(): string { return this.token; }
  async stop(): Promise<void> {
    const server = this.server; this.server = null; this.origin = '';
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.headers.authorization !== `Bearer ${this.token}`) {
      res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Unauthorized local compatibility request' } })); return;
    }
    if (req.method !== 'POST' || !['/v1/responses', '/responses'].includes(new URL(req.url ?? '/', 'http://localhost').pathname)) {
      res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Unsupported compatibility endpoint' } })); return;
    }
    const localRequestId = `c0dex-${randomUUID()}`;
    res.setHeader('x-c0dex-request-id', localRequestId);
    let requestId = localRequestId;
    let input: Json = {};
    let endpoint = '';
    let httpStatus: number | undefined;
    let controller: AbortController | undefined;
    let timedOut = false;
    let headerDeadline: NodeJS.Timeout | undefined;
    const report = (message: string, details: string) => this.onDiagnostic?.({ source: 'http', level: 'error', message, details: `${endpoint ? `POST ${safeEndpoint(endpoint)}\n` : ''}Bridge request: ${localRequestId}\n${details}`, method: 'POST /chat/completions', requestId, ...(typeof input.model === 'string' ? { model: input.model } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}) });
    try {
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 32 * 1024 * 1024) {
          report('Compatible API request exceeds the attachment size limit', `Request size exceeded 33554432 bytes; request content was not recorded.`);
          res.writeHead(413, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Compatibility request exceeds the 32 MB limit', type: 'invalid_request_error' } })); return;
        }
        chunks.push(Buffer.from(chunk));
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json;
      endpoint = `${this.getBaseUrl().replace(/\/+$/, '')}/chat/completions`;
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      const key = this.getApiKey(); if (key) headers.authorization = `Bearer ${key}`;
      controller = new AbortController(); this.controllers.add(controller);
      const currentController = controller;
      res.once('close', () => currentController.abort());
      // A stalled connection must become recoverable; running streams have no fixed duration limit.
      headerDeadline = setTimeout(() => { timedOut = true; currentController.abort(); }, 300_000);
      const upstream = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(await toChatRequest(input)), signal: currentController.signal });
      clearTimeout(headerDeadline); headerDeadline = undefined;
      httpStatus = upstream.status;
      requestId = upstream.headers.get('x-request-id') ?? upstream.headers.get('request-id') ?? upstream.headers.get('x-amzn-requestid') ?? localRequestId;
      res.setHeader('x-request-id', requestId);
      if (!upstream.ok) {
        const body = await upstream.text();
        report('Compatible API returned an HTTP error', `HTTP ${upstream.status} ${upstream.statusText}\n${body}`);
        if (res.destroyed) return;
        // Core identifies recoverable context overflow from Responses stream events.
        // Chat Completions providers often return it only as an HTTP error body.
        if (input.stream !== false && upstream.status === 400) {
          let error: Json | undefined;
          try { error = JSON.parse(body).error; } catch { /* Preserve other upstream errors. */ }
          if (error?.code === 'context_length_exceeded') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            writeSse(res, 'response.failed', { type: 'response.failed', response: { id: `resp_${randomUUID()}`, object: 'response', status: 'failed', model: input.model, error: { code: 'context_length_exceeded', message: String(error.message || 'Context capacity exceeded') } } });
            res.end(); return;
          }
        }
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' }); res.end(body); return;
      }
      if (input.stream === false) {
        const chat = await upstream.json() as Json;
        const error = upstreamError(chat); if (error) throw new CompatibilityUpstreamError(error);
        const result = responseFromChat(chat);
        if (!res.destroyed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result)); }
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      await streamChat(upstream, res);
    } catch (error) {
      // Disconnecting the caller or stopping the app intentionally aborts active requests.
      if (controller?.signal.aborted && !timedOut) { if (!res.destroyed && !res.writableEnded) res.destroy(); return; }
      report(timedOut ? 'Compatible API connection timed out' : 'Compatible API request failed', errorDetails(error));
      const detail = timedOut ? 'The compatible API connection timed out.' : error instanceof Error ? error.message : 'Compatibility translation failed';
      const payload = error instanceof CompatibilityUpstreamError && error.payload && typeof error.payload === 'object' ? error.payload as Json : {};
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { ...payload, message: detail, type: payload.type ?? 'upstream_error' } })); }
      else if (payload.code === 'context_length_exceeded') {
        writeSse(res, 'response.failed', { type: 'response.failed', response: { id: `resp_${randomUUID()}`, object: 'response', status: 'failed', model: input.model, error: { code: 'context_length_exceeded', message: detail } } }); res.end();
      } else { writeSse(res, 'error', { type: 'error', error: { ...payload, message: detail, type: payload.type ?? 'upstream_error' } }); res.end(); }
    } finally {
      clearTimeout(headerDeadline);
      if (controller) this.controllers.delete(controller);
    }
  }
  constructor(private readonly getBaseUrl: () => string, private readonly getApiKey: () => string | null, private readonly onDiagnostic?: (input: DiagnosticInput) => void) {}
}

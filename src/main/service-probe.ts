import { randomUUID } from 'node:crypto';
import type { ProviderProfile } from '../shared/types';
import type { DiagnosticInput, DiagnosticRecord, ServiceProbeResult } from '../shared/diagnostics';

async function errorBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = []; let size = 0;
  let oversized = false;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      if (size + value.length > 16_384) { oversized = true; break; }
      chunks.push(value); size += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (oversized) return '[Oversized error body omitted]';
  return Buffer.concat(chunks).toString('utf8');
}

/** Checks reachability/authentication only. Does not generate text or execute tools. */
export async function probeModelService(profile: ProviderProfile, apiKey: string | null, record: (input: DiagnosticInput) => DiagnosticRecord): Promise<ServiceProbeResult> {
  const started = Date.now(); const clientId = randomUUID();
  const endpoint = `${profile.baseUrl.replace(/\/+$/, '')}/models`;
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid model service URL');
  const common = { source: 'http' as const, method: 'GET /models', providerId: profile.id, model: profile.defaultModel };
  try {
    const response = await fetch(endpoint, { headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), 'X-C0dex-Request-Id': clientId }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    const requestId = response.headers.get('x-request-id') || response.headers.get('request-id') || response.headers.get('x-correlation-id') || clientId;
    const body = response.ok ? '' : await errorBody(response);
    if (response.ok) await response.body?.cancel().catch(() => {});
    const entry = record({ ...common, requestId, httpStatus: response.status, level: response.ok ? 'info' : 'error', message: response.ok ? 'Model service connection check succeeded' : 'Model service connection check failed', details: `${endpoint}\nHTTP ${response.status}\n${body}` });
    return { ok: response.ok, httpStatus: response.status, elapsedMs: Date.now() - started, requestId: entry.requestId, diagnosticId: entry.id, message: response.ok ? 'connected' : response.status === 404 || response.status === 405 ? 'models_endpoint_unavailable' : 'connection_failed' };
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? `\n${error.cause.message}` : '';
    const entry = record({ ...common, requestId: clientId, level: 'error', message: 'Model service network connection failed', details: `${endpoint}\n${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}${cause}` });
    return { ok: false, elapsedMs: Date.now() - started, requestId: entry.requestId, diagnosticId: entry.id, message: 'connection_failed' };
  }
}

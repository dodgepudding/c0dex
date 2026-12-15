import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { SpeechServiceSettings, SpeechTranscript } from '../shared/types';

export function speechEndpoint(baseUrl: string, route: 'audio/transcriptions' | 'audio/speech'): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith(`/${route}`) ? clean : `${clean}/${route}`;
}

export function speechError(response: Response, body: string): Error {
  let description = body.slice(0, 1200);
  try { const value = JSON.parse(body); description = String(value.error?.message ?? value.message ?? description).slice(0, 1200); } catch { /* Keep the provider response text. */ }
  return new Error(`Speech service returned ${response.status}: ${description || response.statusText}`);
}

export async function synthesizeSpeech(config: SpeechServiceSettings, key: string | null, text: string) {
  if (!config.baseUrl || !config.model) throw new Error('Configure a TTS URL and model in Settings first');
  if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('TTS text must contain between 1 and 20,000 characters');
  const endpoint = speechEndpoint(config.baseUrl, 'audio/speech');
  const signal = AbortSignal.timeout(120_000);
  const headers = key ? { Authorization: `Bearer ${key}` } : undefined;
  let response = await fetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ model: config.model, input: text, voice: config.voice || (config.model === 'edge-tts' ? 'zh-CN-YunxiNeural' : 'alloy'), response_format: 'mp3' }), signal,
  });
  if (!response.ok) throw speechError(response, await response.text());
  // Some TTS services return an audio or stream URL in a JSON response.
  if (response.headers.get('content-type')?.includes('json')) {
    const value = await response.json() as { audio_url?: unknown; stream_url?: unknown; error?: { message?: string } };
    const reference = value.audio_url ?? value.stream_url;
    if (typeof reference !== 'string') throw new Error(value.error?.message || 'TTS response did not contain audio_url or stream_url');
    const url = new URL(reference, endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('TTS returned an invalid audio URL');
    response = await fetch(url, { headers: url.origin === new URL(endpoint).origin ? headers : undefined, signal });
    if (!response.ok) throw speechError(response, await response.text());
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > 30 * 1024 * 1024) throw new Error('TTS response is empty or larger than 30 MB');
  let mimeType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  if (mimeType === 'application/octet-stream') {
    mimeType = buffer.toString('ascii', 0, 4) === 'RIFF' ? 'audio/wav' : buffer.toString('ascii', 0, 4) === 'OggS' ? 'audio/ogg' : 'audio/mpeg';
  }
  if (!mimeType.startsWith('audio/')) throw new Error(`TTS returned ${mimeType}, expected audio`);
  return { data: buffer.toString('base64'), mimeType };
}

type StreamSession = {
  id: string; owner: number; socket: WebSocket; config: SpeechServiceSettings;
  segments: Map<number, string>; nextSegment: number; state: 'connecting' | 'recording' | 'finishing';
  deadline: ReturnType<typeof setTimeout>; finishTimer?: ReturnType<typeof setTimeout>;
  resolve?: (text: string) => void; reject?: (error: Error) => void;
};

export class SpeechStreams {
  private sessions = new Map<string, StreamSession>();
  constructor(private emit: (owner: number, event: SpeechTranscript) => void) {}

  async start(config: SpeechServiceSettings, key: string | null, owner: number): Promise<string> {
    config = { ...config, asrMode: config.asrMode ?? (config.model.startsWith('sherpa-onnx-streaming-') ? 'websocket-float32' : 'upload') };
    if (!config.baseUrl || !config.model || !['websocket-pcm16', 'websocket-float32'].includes(config.asrMode ?? '')) throw new Error('Configure a streaming ASR service first');
    if ([...this.sessions.values()].some(session => session.owner === owner)) throw new Error('A speech recording is already active');
    const url = new URL(`${speechEndpoint(config.baseUrl, 'audio/transcriptions')}/stream`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('model', config.model);
    const socket = new WebSocket(url, { headers: key ? { Authorization: `Bearer ${key}` } : undefined, handshakeTimeout: 10_000, maxPayload: 1024 * 1024 });
    const id = randomUUID();
    const session: StreamSession = { id, owner, socket, config, segments: new Map(), nextSegment: 0, state: 'connecting', deadline: setTimeout(() => this.fail(session, new Error('Speech recording exceeded five minutes')), 300_000) };
    this.sessions.set(id, session);
    socket.on('message', data => this.receive(session, data.toString()));
    socket.on('error', error => this.fail(session, error));
    socket.on('close', code => {
      if (!this.sessions.has(id)) return;
      if (session.state === 'finishing' && code === 1000) this.complete(session);
      else this.fail(session, new Error('ASR connection closed during recording'));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const opened = () => { socket.off('error', failed); socket.off('close', closed); resolve(); };
        const failed = (error: Error) => { socket.off('open', opened); socket.off('close', closed); reject(error); };
        const closed = () => failed(new Error('ASR connection closed before opening'));
        socket.once('open', opened); socket.once('error', failed); socket.once('close', closed);
      });
      if (!this.sessions.has(id)) throw new Error('Speech recording was canceled');
      session.state = 'recording';
      return id;
    } catch (error) { this.dispose(session); throw error; }
  }

  write(id: string, samples: ArrayBuffer, owner: number): void {
    const session = this.get(id, owner);
    if (session.state !== 'recording') return;
    if (!(samples instanceof ArrayBuffer) || !samples.byteLength || samples.byteLength % 4 || samples.byteLength > 64_000) throw new Error('Invalid speech audio frame');
    if (session.socket.readyState !== WebSocket.OPEN) throw new Error('ASR connection is unavailable');
    if (session.socket.bufferedAmount > 1024 * 1024) { this.fail(session, new Error('ASR connection cannot keep up with the microphone')); return; }
    const input = new Float32Array(samples);
    const output = Buffer.alloc(input.length * (session.config.asrMode === 'websocket-float32' ? 4 : 2));
    for (let index = 0; index < input.length; index++) {
      if (!Number.isFinite(input[index])) throw new Error('Invalid speech audio samples');
      const value = Math.min(1, Math.max(-1, input[index]));
      if (session.config.asrMode === 'websocket-float32') output.writeFloatLE(value, index * 4);
      else output.writeInt16LE(Math.round(value * (value < 0 ? 32768 : 32767)), index * 2);
    }
    session.socket.send(output);
  }

  finish(id: string, owner: number): Promise<string> {
    const session = this.get(id, owner);
    if (session.state !== 'recording') return Promise.reject(new Error('Speech recording is already finishing'));
    session.state = 'finishing';
    return new Promise((resolve, reject) => {
      session.resolve = resolve; session.reject = reject;
      session.finishTimer = setTimeout(() => this.fail(session, new Error('ASR did not confirm the end of the recording')), 12_000);
      // Sherpa's online server finalizes the utterance on this text frame.
      // PCM16 servers may require trailing silence to emit a final segment.
      if (session.config.asrMode === 'websocket-pcm16') session.socket.send(Buffer.alloc(16000 * 2 * 2));
      session.socket.send('Done');
    });
  }

  cancel(id: string, owner: number): void { const session = this.get(id, owner); session.reject?.(new Error('Speech recording was canceled')); this.dispose(session); }
  cancelOwner(owner: number): void { for (const session of this.sessions.values()) if (session.owner === owner) { session.reject?.(new Error('Speech recording was canceled')); this.dispose(session); } }
  closeAll(): void { for (const session of this.sessions.values()) { session.reject?.(new Error('Speech service stopped')); this.dispose(session); } }

  private get(id: string, owner: number): StreamSession {
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner) throw new Error('Speech recording is no longer active');
    return session;
  }
  private text(session: StreamSession): string { return [...session.segments.entries()].sort(([a], [b]) => a - b).map(([, text]) => text).filter(Boolean).join(' ').trim(); }
  private receive(session: StreamSession, raw: string): void {
    if (!this.sessions.has(session.id)) return;
    if (raw === 'Done!' || raw === 'Done') { if (session.state === 'finishing') this.complete(session); return; }
    let value: { text?: unknown; segment?: number; is_final?: boolean; is_eof?: boolean; error?: string | { message?: string } };
    try { value = JSON.parse(raw); } catch { this.fail(session, new Error('ASR returned an invalid transcript')); return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { this.fail(session, new Error('ASR returned an invalid transcript')); return; }
    if (value.error) { this.fail(session, new Error(typeof value.error === 'string' ? value.error : value.error.message || 'ASR failed')); return; }
    if (typeof value.text === 'string') {
      const segment = Number.isInteger(value.segment) ? value.segment! : session.nextSegment;
      session.segments.set(segment, value.text.trim());
      if (value.is_final && value.segment === undefined && !value.is_eof) session.nextSegment++;
      this.emit(session.owner, { sessionId: session.id, text: this.text(session), isFinal: value.is_final === true });
    }
    if (value.is_eof && session.state === 'finishing') this.complete(session);
    else if (value.is_final && session.state === 'finishing' && session.config.asrMode === 'websocket-pcm16') this.complete(session);
  }
  private complete(session: StreamSession): void {
    const text = this.text(session);
    if (!text) { this.fail(session, new Error('No speech was recognized')); return; }
    session.resolve?.(text); this.dispose(session);
  }
  private fail(session: StreamSession, error: Error): void {
    if (!this.sessions.has(session.id)) return;
    this.emit(session.owner, { sessionId: session.id, text: this.text(session), isFinal: false, error: error.message });
    session.reject?.(error); this.dispose(session);
  }
  private dispose(session: StreamSession): void {
    this.sessions.delete(session.id); clearTimeout(session.deadline); clearTimeout(session.finishTimer);
    if (session.socket.readyState === WebSocket.CONNECTING) session.socket.terminate();
    else if (session.socket.readyState === WebSocket.OPEN) session.socket.close();
  }
}

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-speech-test-'));
await build({ entryPoints: ['src/main/speech.ts'], outfile: path.join(directory, 'speech.mjs'), bundle: true, platform: 'node', format: 'esm', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
const { SpeechStreams, synthesizeSpeech } = await import(pathToFileURL(path.join(directory, 'speech.mjs')));
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const config = (baseUrl, extra = {}) => ({ baseUrl, model: 'sherpa-onnx-streaming-zipformer-zh-14m', voice: '', hasApiKey: false, asrMode: 'websocket-float32', ...extra });
const frame = samples => new Float32Array(samples).buffer;

async function websocketServer(handler) {
  const server = http.createServer(); const sockets = new WebSocketServer({ server });
  sockets.on('connection', handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, async close() { for (const client of sockets.clients) client.terminate(); await new Promise(resolve => sockets.close(resolve)); await new Promise(resolve => server.close(resolve)); } };
}

test('Sherpa streaming sends Float32, finalizes with Done, and keeps previous segments when EOF is empty', { timeout: 5000 }, async () => {
  const updates = []; let received; let request;
  const server = await websocketServer((socket, req) => {
    request = req;
    socket.on('message', (data, binary) => {
      if (binary) {
        received = data;
        socket.send(JSON.stringify({ text: '你好', segment: 0, is_final: false }));
        socket.send(JSON.stringify({ text: '你好世界', segment: 0, is_final: true }));
        socket.send(JSON.stringify({ text: '今天很好', segment: 1, is_final: true }));
      } else {
        assert.equal(data.toString(), 'Done');
        socket.send(JSON.stringify({ text: '', segment: 2, is_final: true, is_eof: true }));
        socket.send('Done!');
      }
    });
  });
  const streams = new SpeechStreams((owner, value) => updates.push({ owner, ...value }));
  try {
    const id = await streams.start(config(server.baseUrl), 'test-key', 17);
    assert.throws(() => streams.write(id, frame([0]), 18), /no longer active/);
    streams.write(id, frame([-1, -0.5, 0, 0.5, 1]), 17);
    assert.equal(await streams.finish(id, 17), '你好世界 今天很好');
    assert.deepEqual([...Array(5)].map((_, index) => received.readFloatLE(index * 4)), [-1, -0.5, 0, 0.5, 1]);
    assert.equal(request.headers.authorization, 'Bearer test-key');
    assert.equal(new URL(request.url, server.baseUrl).searchParams.get('model'), 'sherpa-onnx-streaming-zipformer-zh-14m');
    assert.ok(updates.some(update => update.text === '你好' && !update.isFinal));
    assert.ok(updates.every(update => update.owner === 17 && !update.error));
    const next = await streams.start(config(server.baseUrl), null, 17);
    streams.cancel(next, 17);
  } finally { streams.closeAll(); await server.close(); }
});

test('PCM16 conversion preserves signed samples and server errors reject finishing', { timeout: 5000 }, async () => {
  const frames = []; const errors = [];
  const server = await websocketServer(socket => socket.on('message', (data, binary) => {
    if (binary) frames.push(data);
    else socket.send(JSON.stringify({ error: { message: 'ASR model unavailable' } }));
  }));
  const streams = new SpeechStreams((owner, value) => { if (value.error) errors.push(value.error); });
  try {
    const id = await streams.start(config(server.baseUrl, { asrMode: 'websocket-pcm16' }), null, 1);
    assert.throws(() => streams.write(id, frame([NaN]), 1), /Invalid speech audio samples/);
    streams.write(id, frame([-1, -0.5, 0, 0.5, 1]), 1);
    await assert.rejects(streams.finish(id, 1), /ASR model unavailable/);
    assert.deepEqual([...Array(5)].map((_, index) => frames[0].readInt16LE(index * 2)), [-32768, -16384, 0, 16384, 32767]);
    assert.ok(errors.includes('ASR model unavailable'));
  } finally { streams.closeAll(); await server.close(); }
});

test('malformed transcripts and interrupted finishing return recoverable errors', { timeout: 5000 }, async () => {
  for (const response of ['null', 'disconnect']) {
    const server = await websocketServer(socket => socket.on('message', (data, binary) => {
      if (binary) socket.send(JSON.stringify({ text: '部分文本', segment: 0, is_final: false }));
      else if (response === 'disconnect') socket.terminate();
      else socket.send(response);
    }));
    const errors = [];
    const streams = new SpeechStreams((owner, value) => { if (value.error) errors.push(value.error); });
    try {
      const id = await streams.start(config(server.baseUrl), null, 1);
      streams.write(id, frame([0.2]), 1);
      await assert.rejects(streams.finish(id, 1), /invalid transcript|connection closed/);
      assert.equal(errors.length, 1);
      const next = await streams.start(config(server.baseUrl), null, 1);
      streams.cancel(next, 1);
    } finally { streams.closeAll(); await server.close(); }
  }
});

test('TTS accepts binary, root-relative audio_url and stream_url responses without playing JSON', { timeout: 5000 }, async () => {
  const wav = Buffer.from('RIFF0000WAVE'); const requests = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', data => body += data); req.on('end', () => {
      requests.push({ url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(wav); }
      else if (requests.at(-1).body.input === 'binary') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end(Buffer.from([0xff, 0xf3, 0x64, 0])); }
      else { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(requests.at(-1).body.input === 'stream' ? { stream_url: '/v1/audio/speech/stream/token' } : { audio_url: '/audio/sample.wav' })); }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const service = config(`http://127.0.0.1:${server.address().port}/v1`, { model: 'edge-tts' });
  try {
    const direct = await synthesizeSpeech(service, 'test-key', 'binary');
    assert.equal(direct.mimeType, 'audio/mpeg'); assert.equal(requests[0].body.voice, 'zh-CN-YunxiNeural');
    for (const text of ['url', 'stream']) {
      const audio = await synthesizeSpeech(service, 'test-key', text);
      assert.equal(audio.mimeType, 'audio/wav'); assert.deepEqual(Buffer.from(audio.data, 'base64'), wav);
    }
    assert.ok(requests.some(req => req.url === '/audio/sample.wav'));
    assert.ok(requests.some(req => req.url === '/v1/audio/speech/stream/token'));
    assert.ok(requests.every(req => req.auth === 'Bearer test-key'));
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('microphone worklet resamples hardware rates to 16 kHz and keeps the last partial frame', () => {
  const code = fs.readFileSync('src/renderer/voice-recorder.worklet.js', 'utf8');
  for (const rate of [16000, 44100, 48000]) {
    let Processor; const messages = [];
    const sandbox = { sampleRate: rate, Float32Array, AudioWorkletProcessor: class { constructor() { this.port = { postMessage: value => messages.push(value) }; } }, registerProcessor: (_, value) => Processor = value };
    vm.runInNewContext(code, sandbox);
    const processor = new Processor(); const count = rate + 333;
    for (let index = 0; index < count; index += 128) {
      const length = Math.min(128, count - index);
      processor.process([[new Float32Array(length).fill(0.2), new Float32Array(length).fill(0.6)]]);
    }
    processor.port.onmessage({ data: 'flush' });
    const samples = messages.filter(value => value.type === 'samples').flatMap(value => Array.from(new Float32Array(value.samples)));
    assert.ok(Math.abs(samples.length - Math.ceil(count * 16000 / rate)) <= 1, `Incorrect sample count at ${rate} Hz`);
    assert.ok(samples.every(value => Math.abs(value - 0.4) < 1e-6));
    assert.equal(messages.at(-1).type, 'flushed');
  }
});

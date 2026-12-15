import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ stdin: { contents: "export { VoiceActivity } from './src/renderer/voice-activity'; export { SpeechSentences, VoiceReplyQueue } from './src/renderer/voice-reply';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node' });
const { VoiceActivity, SpeechSentences, VoiceReplyQueue } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const feed = (activity, amplitude, ms) => { for (let i = 0; i < ms; i += 100) activity.push(new Float32Array(1600).fill(amplitude)); };

test('utterances auto-end after speech and 800 ms silence, never from silence or clicks alone', () => {
  let sends = 0; const activity = new VoiceActivity(() => sends++);
  feed(activity, 0.003, 20000);
  feed(activity, 0.08, 100); feed(activity, 0, 1000);
  assert.equal(sends, 0);
  feed(activity, 0.08, 700); feed(activity, 0, 400); feed(activity, 0.08, 500);
  feed(activity, 0, 700); assert.equal(sends, 0);
  feed(activity, 0, 100); assert.equal(sends, 1);
  feed(activity, 0.08, 1000); feed(activity, 0, 1000); assert.equal(sends, 1);
});

test('continuous speech is capped at 30 seconds', () => {
  let sends = 0; const activity = new VoiceActivity(() => sends++);
  feed(activity, 0.05, 29900); assert.equal(sends, 0);
  feed(activity, 0.05, 100); assert.equal(sends, 1);
});

test('idle microphone sessions are renewed without sending a silent message', () => {
  let sends = 0; let renewals = 0;
  const activity = new VoiceActivity(() => sends++, () => renewals++);
  feed(activity, 0.003, 60000);
  assert.equal(sends, 0); assert.equal(renewals, 1);
});

test('streaming sentence chunks are emitted early and fenced code is not spoken', () => {
  const sentences = new SpeechSentences();
  assert.deepEqual(sentences.push('你好，我正在'), []);
  assert.deepEqual(sentences.push('查看这个项目。'), ['你好，我正在查看这个项目。']);
  assert.deepEqual(sentences.push('\n```js\nconsole.log("secret!");\n```\n下一句回复还没有结束'), []);
  assert.deepEqual(sentences.push('', true), ['下一句回复还没有结束']);
  assert.deepEqual(sentences.push('', true), []);
});

test('first sentence plays before model completion, audio plays in order, and listening resumes after the last audio', async () => {
  const spoken = []; const generated = []; const active = []; const errors = []; const first = deferred(); const second = deferred();
  const queue = new VoiceReplyQueue({
    synthesize: async text => { generated.push(text); return { data: text, mimeType: 'audio/mpeg' }; },
    play: audio => { spoken.push(audio.data); const wait = spoken.length === 1 ? first : second; return { done: wait.promise, stop: wait.resolve }; },
    active: value => active.push(value), error: reason => errors.push(reason),
  });
  queue.append('这是模型生成的第一句话。'); await tick();
  assert.deepEqual(spoken, ['这是模型生成的第一句话。']);
  queue.append('这是第二句还未结束'); queue.finish(); await tick();
  assert.equal(generated.length, 2); assert.equal(spoken.length, 1);
  assert.equal(active.at(-1), true);
  first.resolve(); await tick(); assert.equal(spoken.length, 2);
  second.resolve(); await tick(); assert.equal(active.at(-1), false); assert.deepEqual(errors, []);
});

test('pausing stops playback and late TTS responses cannot leak into a new conversation', async () => {
  const request = deferred(); const played = []; const active = [];
  const queue = new VoiceReplyQueue({ synthesize: () => request.promise, play: audio => { played.push(audio.data); return { done: Promise.resolve(), stop() {} }; }, active: value => active.push(value), error: reason => assert.fail(reason) });
  queue.append('这是已经退出的聊天回复。'); await tick(); queue.cancel();
  request.resolve({ data: 'old', mimeType: 'audio/mpeg' }); await tick();
  assert.deepEqual(played, []); assert.equal(active.at(-1), false);
  queue.begin(); queue.append('这是新的聊天中的回复。'); await tick();
  assert.equal(played.length, 1);
  let stopped = false; const playback = deferred();
  const playing = new VoiceReplyQueue({ synthesize: async () => ({ data: 'audio', mimeType: 'audio/mpeg' }), play: () => ({ done: playback.promise, stop() { stopped = true; playback.resolve(); } }), active() {}, error: reason => assert.fail(reason) });
  playing.append('正在播放的一句语音回复。'); await tick(); playing.cancel(); await tick();
  assert.equal(stopped, true);
});

test('TTS failures pause speech without an unhandled rejection or repeated requests', async () => {
  let attempts = 0; const errors = []; const active = [];
  const queue = new VoiceReplyQueue({ synthesize: async () => { attempts++; throw new Error('TTS unavailable'); }, play: () => assert.fail('Must not play failed audio'), active: value => active.push(value), error: reason => errors.push(reason.message) });
  queue.append('这是第一句服务失败的回复。'); queue.append('这是第二句应该跳过的回复。'); queue.finish(); await tick();
  assert.equal(attempts, 1); assert.deepEqual(errors, ['TTS unavailable']); assert.equal(active.at(-1), false);
});

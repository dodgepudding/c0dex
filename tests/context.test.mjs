import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';

const bundle = await build({ stdin: { contents: "export * from './src/shared/context-settings'; export { CodexRpc } from './src/main/rpc'; export { ChatCompletionsCompatServer } from './src/main/chat-completions-compat'; export { LocalStore } from './src/main/store';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node' });
const { contextConfig, normalizeContextWindows, CodexRpc, ChatCompletionsCompatServer, LocalStore } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('context capacity defaults to 128K with answer headroom, validates input and survives per-service persistence', () => {
  assert.deepEqual(contextConfig({}, 'unknown-custom-model'), { model_context_window: 131072, model_auto_compact_token_limit: 98304 });
  const modelContextWindows = normalizeContextWindows({ small: 32768, large: 262144, removed: 123 }, ['small', 'large']);
  assert.deepEqual(contextConfig({ modelContextWindows }, 'small'), { model_context_window: 32768, model_auto_compact_token_limit: 24576 });
  for (const value of [null, [], { small: 1 }, { small: 131072.5 }, { small: '131072' }, { small: Infinity }]) assert.throws(() => normalizeContextWindows(value, ['small']));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-context-store-'));
  try {
    const store = new LocalStore(temp);
    store.saveProviderProfile({ id: 'first', name: 'First', baseUrl: 'http://first.test/v1', models: ['small', 'large'], defaultModel: 'small', hasApiKey: false, chatCompletionsCompat: true, modelContextWindows });
    store.saveProviderProfile({ id: 'second', name: 'Second', baseUrl: 'http://second.test/v1', models: ['small'], defaultModel: 'small', hasApiKey: false, chatCompletionsCompat: false, modelContextWindows: { small: 8192 } });
    const restored = new LocalStore(temp); restored.selectProvider('second'); assert.equal(contextConfig(restored.preferences.provider, 'small').model_context_window, 8192);
    restored.selectProvider('first'); assert.equal(contextConfig(restored.preferences.provider, 'small').model_context_window, 32768);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('compatibility maps context overflow to a recoverable Responses event and preserves authentication errors', async () => {
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', data => body += data); req.on('end', () => {
      const request = JSON.parse(body);
      res.writeHead(request.model === 'auth' ? 401 : 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: request.model === 'auth' ? 'invalid_api_key' : 'context_length_exceeded', message: 'Synthetic error' } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const proxy = new ChatCompletionsCompatServer(() => `http://127.0.0.1:${server.address().port}/v1`, () => null);
  try {
    await proxy.start();
    async function request(model, stream = true) { return fetch(`${proxy.baseUrl}/responses`, { method: 'POST', headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, stream, input: 'test' }) }); }
    const context = await request('context'); assert.equal(context.status, 200);
    const event = await context.text(); assert.ok(event.includes('event: response.failed')); assert.ok(event.includes('context_length_exceeded'));
    const auth = await request('auth'); assert.equal(auth.status, 401); assert.equal((await auth.json()).error.code, 'invalid_api_key');
    const nonstream = await request('context', false); assert.equal(nonstream.status, 400); assert.equal((await nonstream.json()).error.code, 'context_length_exceeded');
  } finally { await proxy.stop(); await new Promise(resolve => server.close(resolve)); }
});

test('pinned core automatically summarizes through the configured Chat Completions service and recovers from context overflow without deleting visible history', { timeout: 45000 }, async () => {
  const triple = process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : process.platform === 'win32' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc` : `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
  const binary = path.resolve('build/codex/vendor', triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-context-runtime-')); const home = path.join(directory, 'home'); const project = path.join(directory, 'project'); fs.mkdirSync(home); fs.mkdirSync(project);
  const requests = []; const notifications = []; let rpc; let proxy;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', data => body += data); req.on('end', () => {
      const request = JSON.parse(body); requests.push({ url: req.url, key: req.headers.authorization, ...request });
      if (requests.length === 2) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'prompt (18000 tokens) leaves no room to answer in the context (16384); requests are never truncated', type: 'invalid_request_error', param: 'input', code: 'context_length_exceeded' } }));
        return;
      }
      const id = `chat-test-${requests.length}`;
      const usage = { prompt_tokens: requests.length === 1 ? 13000 : 500, completion_tokens: 20, total_tokens: requests.length === 1 ? 13020 : 520 };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id, model: request.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'SUMMARY_KEEP_TEST_TASK: preserve the project decisions and latest user request.' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id, model: request.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    proxy = new ChatCompletionsCompatServer(() => `http://127.0.0.1:${server.address().port}/v1`, () => 'synthetic-service-key'); await proxy.start();
    rpc = new CodexRpc(binary, ['app-server', '--listen', 'stdio://', '-c', 'model_provider="c0dex_custom"', '-c', 'model_providers.c0dex_custom.name="C0dex custom API"', '-c', `model_providers.c0dex_custom.base_url=${JSON.stringify(proxy.baseUrl)}`, '-c', 'model_providers.c0dex_custom.wire_api="responses"', '-c', 'model_providers.c0dex_custom.requires_openai_auth=false', '-c', 'model_providers.c0dex_custom.env_key="C0DEX_COMPAT_LOCAL_KEY"', '-c', 'model_providers.c0dex_custom.stream_max_retries=0', '-c', 'model_providers.c0dex_custom.request_max_retries=0'], { ...process.env, CODEX_HOME: home, C0DEX_COMPAT_LOCAL_KEY: proxy.apiKey });
    rpc.on('notification', event => notifications.push(event)); await rpc.start();
    const started = await rpc.request('thread/start', { cwd: project, model: 'custom-model', modelProvider: 'c0dex_custom', config: contextConfig({ modelContextWindows: { 'custom-model': 16384 } }, 'custom-model'), sandbox: 'read-only', approvalPolicy: 'never' });
    const threadId = started.thread.id;
    async function completed(request) {
      let handler; let timer;
      const done = new Promise((resolve, reject) => {
        timer = setTimeout(() => { rpc.off('notification', handler); reject(new Error('Turn did not finish')); }, 12000);
        handler = event => { if (event.method === 'turn/completed' && event.params.threadId === threadId) { clearTimeout(timer); rpc.off('notification', handler); resolve(event.params.turn); } };
        rpc.on('notification', handler);
      });
      try { await request(); const turn = await done; assert.equal(turn.status, 'completed', JSON.stringify(turn.error)); }
      finally { clearTimeout(timer); rpc.off('notification', handler); }
    }
    await completed(() => rpc.request('turn/start', { threadId, input: [{ type: 'text', text: 'Original user request: keep the project and its decisions.', text_elements: [] }] }));
    await completed(() => rpc.request('turn/start', { threadId, input: [{ type: 'text', text: 'Continue this same project after automatic compaction.', text_elements: [] }] }));
    const compactions = notifications.filter(event => event.method === 'item/completed' && event.params.item?.type === 'contextCompaction');
    assert.ok(compactions.length >= 1, 'Core must compact automatically at the configured threshold');
    assert.ok(requests.length >= 4, 'Oversized summary requests are reduced and retried before answering the user');
    assert.ok(requests.every(request => request.url === '/v1/chat/completions' && request.key === 'Bearer synthetic-service-key'));
    const compactPrompt = requests.find(request => JSON.stringify(request.messages).toLowerCase().includes('summar'));
    assert.ok(compactPrompt, 'Compaction uses a summarization prompt, not arbitrary truncation');
    const lastRequest = JSON.stringify(requests.at(-1).messages);
    assert.ok(lastRequest.includes('SUMMARY_KEEP_TEST_TASK')); assert.ok(lastRequest.includes('Continue this same project'));
    const thread = await rpc.request('thread/read', { threadId, includeTurns: true });
    assert.ok(JSON.stringify(thread.thread.turns).includes('Original user request'), 'Visible transcript retains the original user message');
    await completed(() => rpc.request('thread/compact/start', { threadId }));
    assert.ok(notifications.filter(event => event.method === 'item/completed' && event.params.item?.type === 'contextCompaction').length > compactions.length, 'Manual compaction also completes');
    await rpc.request('thread/unsubscribe', { threadId });
    await rpc.request('thread/resume', { threadId, model: 'smaller-model', modelProvider: 'c0dex_custom', config: contextConfig({ modelContextWindows: { 'smaller-model': 8192 } }, 'smaller-model') });
    await completed(() => rpc.request('turn/start', { threadId, model: 'smaller-model', input: [{ type: 'text', text: 'Continue with a smaller context.', text_elements: [] }] }));
    const usage = notifications.filter(event => event.method === 'thread/tokenUsage/updated').at(-1);
    assert.equal(usage?.params.tokenUsage.modelContextWindow, Math.floor(8192 * 0.95), 'Core reserves 5% of the updated model capacity');
  } finally {
    await rpc?.stop(); await proxy?.stop(); await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

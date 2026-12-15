import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
const bundle = await build({ stdin: { contents: `export * from './src/shared/thread-actions'; export * from './src/main/thread-markdown'; export * from './src/main/thread-management'; export { LocalStore } from './src/main/store'; export { CodexRpc } from './src/main/rpc'; export { ChatCompletionsCompatServer } from './src/main/chat-completions-compat'; export { getTexts } from './src/renderer/i18n';`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node' });
const { threadTitle, sortThreads, threadIsRunning, threadMenuItems, threadMarkdown, readThreadHistory, manageThread, deleteStoredThread, LocalStore, CodexRpc, ChatCompletionsCompatServer, getTexts } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const chat = { id: 'chat-123456789', preview: 'First question', cwd: '/project', updatedAt: 10 };

test('menu targets support inverse markers and disable destructive actions while running', () => {
  for (const language of ['zh', 'en']) {
    const t = getTexts(language);
    const idle = threadMenuItems(chat, t);
    assert.deepEqual(idle.map(x => x.action), ['rename', 'pin', 'unread', 'compact', 'copy', 'delete']);
    assert.ok(idle.every(x => x.enabled));
    const marked = threadMenuItems({ ...chat, pinned: true, unread: true, status: { type: 'active' } }, t);
    assert.equal(marked[1].label, t.unpinChat); assert.equal(marked[2].label, t.markRead);
    assert.deepEqual(marked.filter(x => !x.enabled).map(x => x.action), ['compact', 'delete']);
  }
  assert.ok(threadIsRunning({ turns: [{ status: 'inProgress' }] }));
  assert.equal(threadTitle({ ...chat, name: 'Custom title' }), 'Custom title');
  const list = [chat, { ...chat, id: 'newest', updatedAt: 100 }, { ...chat, id: 'pinned', pinned: true, updatedAt: 1 }];
  assert.deepEqual(sortThreads(list).map(x => x.id), ['pinned', 'newest', chat.id]);
  assert.equal(list[0], chat, 'Sorting does not mutate React state');
});

test('pin and unread markers survive restart, migrate existing stores, and deletion retains usage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-thread-state-'));
  try {
    const store = new LocalStore(dir);
    store.updateThreadMetadata(chat.id, { pinned: true, unread: true });
    store.updateThreadMetadata('other', { pinned: true });
    assert.deepEqual(new LocalStore(dir).threadMetadata(chat.id), { pinned: true, unread: true });
    store.updateThreadMetadata(chat.id, { unread: false });
    assert.deepEqual(store.threadMetadata(chat.id), { pinned: true, unread: false });
    for (const patch of [null, [], { name: 'wrong' }, { pinned: 1 }]) assert.throws(() => store.updateThreadMetadata(chat.id, patch));
    store.recordTokenUsageSnapshot({ threadId: chat.id, turnId: 'turn', model: 'test', providerId: 'test', usage: { total: { inputTokens: 40, outputTokens: 10, totalTokens: 50 } }, turnActive: true });
    store.forgetThread(chat.id);
    assert.deepEqual(new LocalStore(dir).threadMetadata(chat.id), {});
    assert.equal(store.tokenUsageStats().models[0].totalTokens, 50);
    assert.equal(store.threadMetadata('other').pinned, true);
    const old = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')); delete old.threadMetadata;
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(old));
    assert.deepEqual(new LocalStore(dir).threadMetadata(chat.id), {});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Markdown preserves every round, raw replies, attachments, long data URLs and tool output', () => {
  const image = 'data:image/png;base64,' + 'A'.repeat(150000);
  const reply = `**raw Markdown**\n\n![generated](${image})\n\n\`\`\`js\nconst x = 1;\n\`\`\``;
  const thread = { ...chat, name: 'Renamed chat', turns: [
    { id: '1', status: 'completed', startedAt: 1700000000, items: [
      { type: 'userMessage', content: [{ type: 'text', text: 'First question' }, { type: 'localImage', path: 'C:\\Images\\photo.png' }] },
      { type: 'agentMessage', text: reply },
      { type: 'commandExecution', command: 'test', aggregatedOutput: 'tool output with ``````` literal fence', status: 'completed' },
      { type: 'fileChange', changes: [{ path: 'a.ts', diff: '+new code' }] },
    ] },
    { id: '2', status: 'failed', items: [
      { type: 'userMessage', content: [{ type: 'text', text: 'Second question' }] },
      { type: 'reasoning', summary: ['Public summary'], encryptedContent: 'not-public' },
      { type: 'mcpToolCall', arguments: { name: 'test' }, result: { content: [{ type: 'text', text: 'MCP result' }] } },
      { type: 'futureItem', value: 'Preserve unknown items' },
    ], error: { message: 'Turn error' } },
  ] };
  const md = threadMarkdown(thread, 'zh');
  for (const value of ['# Renamed chat', '第1 轮', '第2 轮', 'First question', 'Second question', reply, 'photo.png', 'tool output', '+new code', 'MCP result', 'Public summary', 'Preserve unknown items', 'Turn error']) assert.ok(md.includes(value), value.slice(0, 50));
  assert.ok(md.includes('````````json'));
  assert.ok(!md.includes('not-public'));
});

test('export pages all turns in chronological order instead of using the visible transcript', async () => {
  const calls = [];
  const client = { request: async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/read') return { thread: chat };
    assert.equal(params.itemsView, 'full'); assert.equal(params.sortDirection, 'asc');
    return params.cursor ? { data: [{ id: 'late', items: [] }], nextCursor: null } : { data: Array.from({ length: 100 }, (_, i) => ({ id: String(i), items: [] })), nextCursor: 'next' };
  } };
  const thread = await readThreadHistory(client, chat.id);
  assert.equal(thread.turns.length, 101); assert.equal(thread.turns.at(-1).id, 'late');
  assert.equal(calls[0].params.includeTurns, false); assert.equal(calls.length, 3);
});

test('unloaded chats export without resuming the model runtime', async () => {
  const calls = [];
  const saved = { ...chat, turns: [{ items: [{ type: 'agentMessage', text: 'Persisted reply' }] }] };
  const result = await readThreadHistory({ request: async (method, params) => {
    calls.push(method);
    if (method === 'thread/turns/list') throw new Error('thread not loaded: saved');
    assert.equal(method, 'thread/read'); return { thread: params.includeTurns ? saved : chat };
  } }, chat.id);
  assert.equal(result, saved); assert.deepEqual(calls, ['thread/read', 'thread/turns/list', 'thread/read']);
});

test('delete prepares the configured session roots and never replaces conflicting files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-delete-home-'));
  try {
    const home = path.join(dir, 'custom home'); const calls = [];
    const client = { request: async (method, params) => {
      assert.ok(fs.statSync(path.join(home, 'sessions')).isDirectory());
      assert.ok(fs.statSync(path.join(home, 'archived_sessions')).isDirectory());
      calls.push({ method, params }); return {};
    } };
    await deleteStoredThread(client, chat.id, home);
    await deleteStoredThread(client, chat.id, home);
    assert.deepEqual(calls.map(x => x.method), ['thread/delete', 'thread/delete']);
    fs.rmSync(path.join(home, 'archived_sessions'), { recursive: true });
    fs.writeFileSync(path.join(home, 'archived_sessions'), 'keep existing file');
    await assert.rejects(deleteStoredThread(client, chat.id, home));
    assert.equal(calls.length, 2);
    assert.equal(fs.readFileSync(path.join(home, 'archived_sessions'), 'utf8'), 'keep existing file');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bundled core renames persistently, exports complete replies, and permanently deletes the target only', { timeout: 45000 }, async () => {
  const triple = process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
  const binary = path.resolve('build/codex/vendor', triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-thread-native-'));
  const home = path.join(dir, 'home'); fs.mkdirSync(home);
  let requests = 0; let proxy; let rpc; let stage = 'start';
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => {
    requests++; res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'reply', choices: [{ index: 0, delta: { role: 'assistant', content: '**Exported raw reply**' }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'reply', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const notifications = [];
  try {
    proxy = new ChatCompletionsCompatServer(() => `http://127.0.0.1:${server.address().port}/v1`, () => null); await proxy.start();
    const args = ['app-server', '--listen', 'stdio://', '-c', 'model_provider="c0dex_custom"', '-c', 'model_providers.c0dex_custom.name="Test"', '-c', `model_providers.c0dex_custom.base_url=${JSON.stringify(proxy.baseUrl)}`, '-c', 'model_providers.c0dex_custom.wire_api="responses"', '-c', 'model_providers.c0dex_custom.requires_openai_auth=false', '-c', 'model_providers.c0dex_custom.env_key="C0DEX_TEST_KEY"'];
    const env = { ...process.env, CODEX_HOME: home, C0DEX_TEST_KEY: proxy.apiKey };
    rpc = new CodexRpc(binary, args, env); rpc.on('notification', event => notifications.push(event)); await rpc.start();
    const { thread } = await rpc.request('thread/start', { cwd: dir, model: 'test-model', modelProvider: 'c0dex_custom', sandbox: 'read-only', approvalPolicy: 'never' });
    const other = await rpc.request('thread/start', { cwd: dir, model: 'test-model', modelProvider: 'c0dex_custom', sandbox: 'read-only', approvalPolicy: 'never' });
    for (const [target, question] of [[thread.id, 'First original question'], [thread.id, 'Second original question'], [other.thread.id, 'Other chat to preserve']]) {
      let listener; let timer;
      const done = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Turn timeout')), 12000);
        listener = event => { if (event.method === 'turn/completed' && event.params.threadId === target) resolve(event.params.turn); };
        rpc.on('notification', listener);
      });
      try { await rpc.request('turn/start', { threadId: target, input: [{ type: 'text', text: question, text_elements: [] }] }); assert.equal((await done).status, 'completed'); }
      finally { clearTimeout(timer); rpc.off('notification', listener); }
    }
    stage = 'rename'; await rpc.request('thread/name/set', { threadId: thread.id, name: 'Saved custom name' });
    assert.equal((await rpc.request('thread/read', { threadId: thread.id, includeTurns: false })).thread.name, 'Saved custom name');
    await rpc.stop(); rpc = new CodexRpc(binary, args, env); rpc.on('notification', event => notifications.push(event)); await rpc.start();
    stage = 'rename saved'; await manageThread(rpc, 'thread/name/set', { threadId: thread.id, name: 'Renamed after restart' });
    stage = 'export saved'; const full = await readThreadHistory(rpc, thread.id);
    assert.equal(full.name, 'Renamed after restart'); assert.equal(full.turns.length, 2);
    const md = threadMarkdown(full);
    assert.ok(md.includes('First original question')); assert.ok(md.includes('Second original question'));
    assert.equal(md.split('**Exported raw reply**').length - 1, 2);
    stage = 'list'; const before = await rpc.request('thread/list', { cwd: dir }); assert.ok(before.data.some(x => x.id === thread.id));
    stage = 'load saved chat'; await rpc.request('thread/resume', { threadId: thread.id, excludeTurns: true });
    const archived = path.join(home, 'archived_sessions');
    fs.rmSync(archived, { recursive: true, force: true });
    assert.ok(!fs.existsSync(archived), 'Reproduce an existing home with no archive directory');
    stage = 'delete saved'; await deleteStoredThread(rpc, thread.id, home);
    assert.ok(fs.statSync(archived).isDirectory());
    stage = 'list after delete'; const after = await rpc.request('thread/list', { cwd: dir }); assert.ok(!after.data.some(x => x.id === thread.id));
    stage = 'deleted read'; await assert.rejects(rpc.request('thread/read', { threadId: thread.id, includeTurns: true }));
    stage = 'other read'; const keep = await rpc.request('thread/read', { threadId: other.thread.id, includeTurns: false }); assert.equal(keep.thread.id, other.thread.id);
    assert.equal(requests, 3, 'Copying, renaming and deleting do not call the model API');
  } catch (error) { error.stack = `${stage}: ${error.message}`; throw error; } finally { await rpc?.stop(); await proxy?.stop(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

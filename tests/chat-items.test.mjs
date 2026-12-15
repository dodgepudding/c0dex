import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['src/renderer/chat-items.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { appendReasoningSummary, finishReasoningItems, reasoningLabel, upsertChatItem, mergeChatItems, itemsFromThread } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);

const content = [{ type: 'text', text: '系统盘快满了，给我统计下什么地方占用比较多' }];
const local = { id: 'local-first', clientId: 'first', type: 'userMessage', pending: true, content };
const confirmed = { id: 'server-first', clientId: 'first', type: 'userMessage', content };

test('server started/completed echoes replace the optimistic message once', () => {
  let items = upsertChatItem([], local);
  items = upsertChatItem(items, confirmed);
  items = upsertChatItem(items, confirmed);
  assert.deepEqual(items, [confirmed]);
});

test('identical questions sent separately remain separate messages', () => {
  let items = upsertChatItem([confirmed], { ...local, id: 'local-second', clientId: 'second' });
  const second = { ...confirmed, id: 'server-second', clientId: 'second' };
  items = upsertChatItem(items, second);
  assert.deepEqual(items, [confirmed, second]);
});

test('history and live echoes merge without duplicating or reverting confirmed messages', () => {
  const assistant = { id: 'assistant', type: 'agentMessage', text: '正在扫描。' };
  assert.deepEqual(mergeChatItems([confirmed], [local, assistant]), [confirmed, assistant]);
  assert.deepEqual(mergeChatItems([confirmed], [confirmed, assistant]), [confirmed, assistant]);
  assert.deepEqual(mergeChatItems([], [confirmed, assistant]), [confirmed, assistant]);
});

test('attachment echoes retain canonical content and message order', () => {
  const attachmentContent = [...content, { type: 'localImage', path: '/tmp/example.png' }];
  const previous = { id: 'previous', type: 'agentMessage', text: '先前回复' };
  const pending = { ...local, content: attachmentContent };
  const echo = { ...confirmed, content: attachmentContent };
  assert.deepEqual(upsertChatItem([previous, pending], echo), [previous, echo]);
  assert.deepEqual(itemsFromThread({ turns: [{ items: [previous, echo] }] }), [previous, echo]);
});

test('empty reasoning summaries show a running label and disappear on completion', () => {
  for (const summary of [undefined, [], [''], ['  ', '\n']]) {
    const item = { id: 'reasoning', type: 'reasoning', summary, activityState: 'running' };
    assert.equal(reasoningLabel(item, '正在思考…'), '正在思考…');
    assert.equal(reasoningLabel(finishReasoningItems([item])[0], '正在思考…'), null);
  }
});

test('reasoning summaries stream in order and remain visible when complete', () => {
  let items = appendReasoningSummary([], 'reasoning', 0, '检查');
  items = appendReasoningSummary(items, 'reasoning', 0, '版本');
  items = appendReasoningSummary(items, 'reasoning', 1, '读取配置');
  assert.equal(reasoningLabel(items[0], '正在思考…'), '检查版本\n读取配置');
  assert.equal(reasoningLabel(finishReasoningItems(items)[0], '正在思考…'), '检查版本\n读取配置');
});

test('restored completed reasoning with no summary does not produce an empty row', () => {
  const item = { id: 'reasoning', type: 'reasoning', summary: [], content: ['Private raw reasoning'] };
  const restored = itemsFromThread({ turns: [{ status: 'completed', items: [item] }] });
  assert.equal(reasoningLabel(restored[0], 'Thinking…'), null);
  const running = itemsFromThread({ turns: [{ status: 'inProgress', items: [item] }] });
  assert.equal(reasoningLabel(running[0], 'Thinking…'), 'Thinking…');
});

test('late reasoning events do not restore a completed thinking indicator', () => {
  const complete = { id: 'reasoning', type: 'reasoning', summary: [], activityState: 'completed' };
  const items = upsertChatItem([complete], { ...complete, activityState: 'running' });
  assert.equal(reasoningLabel(items[0], 'Thinking…'), null);
  assert.equal(reasoningLabel(appendReasoningSummary(items, 'reasoning', 0, 'Version checked')[0], 'Thinking…'), 'Version checked');
});

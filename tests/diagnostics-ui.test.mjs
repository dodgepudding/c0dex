import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import DiagnosticsPage, { DiagnosticRecordCard, DiagnosticServiceProbe, diagnosticAdvice, mergeDiagnosticEntries } from './src/renderer/DiagnosticsPage';
      export { diagnosticAdvice, mergeDiagnosticEntries };
      export function page(state, language = 'zh', selectedThreadId) {
        return renderToStaticMarkup(React.createElement(DiagnosticsPage, { state, language, selectedThreadId }));
      }
      export function record(record, language = 'zh', options = {}) {
        return renderToStaticMarkup(React.createElement(DiagnosticRecordCard, { record, language, onCopy: () => {}, ...options }));
      }
      export function probe(result, language = 'zh') {
        return renderToStaticMarkup(React.createElement(DiagnosticServiceProbe, { result, language }));
      }
    `,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(new URL('../package.json', import.meta.url).pathname)});` },
});
const ui = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const baseRecord = {
  id: 'diagnostic-123', at: '2026-10-24T08:30:00.000Z', level: 'error', source: 'http', category: 'rate_limit', retryable: true,
  message: 'Too many requests', details: 'Upstream rejected the request\nquota_exceeded', httpStatus: 429,
  requestId: 'req-abc', providerId: 'provider-a', model: 'my-model', method: 'POST /responses', threadId: 'chat-id', turnId: 'turn-id',
};

test('diagnostic cards show actionable category, underlying metadata, and copy control', () => {
  const markup = ui.record(baseRecord, 'zh', { providerName: '公司模型服务' });
  for (const expected of ['服务限流或额度不足', '检查服务额度和并发限制', 'Too many requests', 'HTTP 状态', '429', 'req-abc', 'my-model', '公司模型服务', 'POST /responses', 'chat-id', 'turn-id', 'diagnostic-123', 'quota_exceeded', '复制详情']) {
    assert.ok(markup.includes(expected), `Missing diagnostic detail: ${expected}`);
  }
  assert.match(markup, /<time dateTime="2026-10-24T08:30:00\.000Z"/i);
  assert.match(markup, /<details class="diagnostic-details"><summary>/);
  assert.ok(!markup.includes('<details class="diagnostic-details" open'));
});

test('diagnostic card details render as text without interpreting raw HTML from a service', () => {
  const markup = ui.record({ ...baseRecord, message: '<svg onload="steal()">', details: '<script>secret()</script>' });
  assert.ok(markup.includes('&lt;svg onload='));
  assert.ok(markup.includes('&lt;script&gt;secret()&lt;/script&gt;'));
  assert.ok(!markup.includes('<script>'));
  assert.match(ui.record(baseRecord, 'en', { busy: true, copied: true }), /<button[^>]*disabled=""[^>]*>/);
});

test('all diagnostic categories provide distinct bilingual recovery guidance', () => {
  const categories = ['authentication', 'rate_limit', 'context_length', 'model_not_found', 'network', 'core_disconnected', 'permission', 'configuration', 'busy', 'unknown'];
  for (const language of ['zh', 'en']) {
    const titles = categories.map(category => {
      const value = ui.diagnosticAdvice(category, language);
      assert.ok(value.title.length > 3);
      assert.ok(value.help.length > 15);
      return value.title;
    });
    assert.equal(new Set(titles).size, categories.length);
  }
  assert.ok(ui.diagnosticAdvice('context_length', 'en').help.includes('Compact'));
  assert.ok(ui.diagnosticAdvice('core_disconnected', 'zh').help.includes('避免重复执行'));
  assert.ok(ui.diagnosticAdvice('network', 'zh').help.includes('不代表服务端一定停止'));
});

test('diagnostic page offers safe recovery, export, and service checks with clear limitations', () => {
  const state = { preferences: { activeProviderId: 'local', providerProfiles: [{ id: 'work', name: '工作服务' }, { id: 'local', name: '本地服务' }] }, runtimeHome: '/example/.c0dex', codexVersion: '0.159.2' };
  const markup = ui.page(state, 'zh', 'chat-id');
  for (const text of ['诊断中心', '打开日志目录', '导出脱敏报告', '重新连接核心', '恢复当前会话', '不会自动重新发送消息或重复执行命令', 'GET /models', '不代表该模型支持工具调用', '正在读取诊断记录', 'aria-label="筛选记录"']) assert.ok(markup.includes(text));
  assert.match(markup, /<option value="local" selected="">本地服务/);
  assert.ok(!markup.includes('自动重发'));
});

test('initial empty configuration keeps diagnosis available and disables unbound actions', () => {
  const markup = ui.page(null, 'en');
  assert.ok(markup.includes('Save a model service in Settings first.'));
  assert.match(markup, /<button[^>]*disabled=""[^>]*>Restore current chat<\/button>/);
  assert.match(markup, /<select aria-label="Select a service" disabled=""/);
  assert.ok(markup.includes('Open log folder'));
});

test('missing model catalog is distinguished from a failed generation API and probe results are localized', () => {
  const probe = { ok: false, elapsedMs: 123.4, diagnosticId: 'probe-id', httpStatus: 404, requestId: 'req-probe', message: 'models_endpoint_unavailable' };
  const unavailable = ui.probe(probe);
  assert.ok(unavailable.includes('模型列表接口不可用'));
  assert.ok(unavailable.includes('无法据此判断生成接口是否可用'));
  assert.ok(unavailable.includes('HTTP 404'));
  assert.ok(unavailable.includes('req-probe'));
  assert.ok(!unavailable.includes('diagnostic-probe-failed'));
  assert.ok(!unavailable.includes('models_endpoint_unavailable'));
  assert.ok(ui.probe({ ...probe, ok: true, httpStatus: 200, message: 'connected' }, 'en').includes('The model list endpoint responded successfully.'));
  assert.ok(ui.probe({ ...probe, message: 'connection_failed' }).includes('无法访问模型列表接口'));
});

test('real-time entries merge with initial snapshots without losing or duplicating events', () => {
  const old = { ...baseRecord, id: 'old', at: '2026-10-23T08:30:00.000Z' };
  const streamed = { ...baseRecord, id: 'live', at: '2026-10-24T09:30:00.000Z' };
  const merged = ui.mergeDiagnosticEntries([old, baseRecord], [baseRecord, streamed]);
  assert.deepEqual(merged.map(record => record.id), ['live', baseRecord.id, 'old']);
  const many = Array.from({ length: 600 }, (_, index) => ({ ...baseRecord, id: `record-${index}`, at: new Date(Date.UTC(2026, 9, 24, 0, index)).toISOString() }));
  const capped = ui.mergeDiagnosticEntries([], many);
  assert.equal(capped.length, 500);
  assert.equal(capped[0].id, 'record-599');
  assert.equal(capped.at(-1).id, 'record-100');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import DiagnosticErrorNotice, { DiagnosticErrorBoundary, DiagnosticCrashFallback, parseDiagnosticMessage } from './src/renderer/DiagnosticErrorNotice';
      export { parseDiagnosticMessage, DiagnosticErrorBoundary };
      export function notice(message, options = {}) {
        return renderToStaticMarkup(React.createElement(DiagnosticErrorNotice, { message, language: 'zh', onDiagnostics() {}, onReload() {}, onReconnect() {}, onDismiss() {}, ...options }));
      }
      export function fallback(message, options = {}) {
        return renderToStaticMarkup(React.createElement(DiagnosticCrashFallback, { message, language: 'zh', ...options }));
      }
      export function boundary(props) {
        const instance = new DiagnosticErrorBoundary(props);
        instance.setState = update => { instance.state = { ...instance.state, ...update }; };
        instance.componentDidMount();
        return instance;
      }
    `,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(new URL('../package.json', import.meta.url).pathname)});` },
});
const ui = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const diagnosticId = '6d25c9a1-1b2c-4a5d-9e8f-001122334455';

test('error notices extract only valid trailing diagnostic IDs and preserve the underlying message', () => {
  assert.deepEqual(ui.parseDiagnosticMessage(`core process exited\n[C0DEX_DIAGNOSTIC:${diagnosticId}]`), { message: 'core process exited', diagnosticId });
  const inline = `[C0DEX_DIAGNOSTIC:${diagnosticId}] user text afterwards`;
  assert.deepEqual(ui.parseDiagnosticMessage(inline), { message: inline });
  const arbitrary = 'message [C0DEX_DIAGNOSTIC:not-a-valid-id]';
  assert.deepEqual(ui.parseDiagnosticMessage(arbitrary), { message: arbitrary });
});

test('error notices classify failures and make history-only reload semantics explicit', () => {
  const markup = ui.notice(`context_length_exceeded [C0DEX_DIAGNOSTIC:${diagnosticId}]`, { canReload: true, canReconnect: true });
  assert.ok(markup.includes('role="alert"'));
  assert.ok(markup.includes('上下文容量不足'));
  assert.ok(markup.includes('压缩上下文'));
  assert.ok(markup.includes('诊断编号'));
  assert.ok(markup.includes(diagnosticId));
  assert.ok(markup.includes('重试加载只重新读取会话记录，不会重发消息或执行命令。'));
  assert.ok(markup.includes('查看诊断'));
  assert.ok(markup.includes('重新连接'));
  assert.ok(markup.includes('aria-label="关闭提示"'));
  assert.match(markup, /<details class="diagnostic-error-original"><summary>/);
  assert.ok(markup.includes('<pre>context_length_exceeded</pre>'));
  assert.ok(!markup.includes('C0DEX_DIAGNOSTIC:'));
});

test('unavailable recovery actions stay absent and reconnect state disables conflicting actions', () => {
  const basic = ui.notice('HTTP 401 invalid_api_key', { language: 'en' });
  assert.ok(basic.includes('Authentication failed'));
  assert.ok(!basic.includes('>Reload chat<'));
  assert.ok(!basic.includes('>Reconnect<'));
  const recovering = ui.notice('Core disconnected', { canReload: true, canReconnect: true, reconnecting: true, language: 'en' });
  assert.ok(recovering.includes('Reconnecting…'));
  assert.match(recovering, /<button[^>]*disabled=""[^>]*title="Reloading only reads chat history/);
});

test('crash fallback exposes manual reload and diagnostic export without rendering raw error HTML', () => {
  const markup = ui.fallback('<script>bad()</script>', { diagnosticId, reportError: 'Disk full' });
  for (const text of ['界面遇到问题', '重新加载界面', '打开日志目录', '导出脱敏报告', '诊断记录保存失败', 'Disk full', diagnosticId]) assert.ok(markup.includes(text));
  assert.ok(markup.includes('&lt;script&gt;bad()&lt;/script&gt;'));
  assert.ok(!markup.includes('<script>'));
});

test('React error boundary reports only message and component stack once without reloading', async () => {
  const calls = [];
  let reloads = 0;
  const previous = globalThis.window;
  globalThis.window = { c0dex: { reportDiagnostic: async (...args) => { calls.push(args); return diagnosticId; } }, location: { reload() { reloads++; } } };
  try {
    const boundary = ui.boundary({ children: 'private conversation', credential: 'private credential' });
    const error = new Error('Renderer failed');
    boundary.state = ui.DiagnosticErrorBoundary.getDerivedStateFromError(error);
    boundary.componentDidCatch(error, { componentStack: '\n at App\n at Chat' });
    boundary.componentDidCatch(error, { componentStack: '\n at App' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [['Renderer failed', '\n at App\n at Chat']]);
    assert.equal(boundary.state.diagnosticId, diagnosticId);
    assert.equal(reloads, 0);
    boundary.componentWillUnmount();
  } finally { globalThis.window = previous; }
});

test('React error boundary keeps diagnostic reporting failures visible', async () => {
  const previous = globalThis.window;
  globalThis.window = { c0dex: { reportDiagnostic: async () => { throw new Error('Diagnostic service unavailable'); } } };
  try {
    const boundary = ui.boundary({ children: 'chat', language: 'en' });
    boundary.componentDidCatch(new Error('Render failed'), { componentStack: '' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(boundary.state.reportError, 'Diagnostic service unavailable');
    boundary.componentWillUnmount();
  } finally { globalThis.window = previous; }
});

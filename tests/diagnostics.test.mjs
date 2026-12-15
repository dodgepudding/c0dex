import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/main/diagnostics.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { DiagnosticStore, DiagnosticLineBuffer, classifyDiagnostic, redactDiagnostics, redactDiagnosticText } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-diagnostics-test-'));
const input = (message, extra = {}) => ({ level: 'error', source: 'http', message, ...extra });

test('classifies embedded provider, HTTP, core and local failures into recoverable categories', () => {
  for (const [value, category, retryable] of [
    ['Error invoking remote method: {"error":{"code":"context_length_exceeded","message":"too long"}}', 'context_length', true],
    ['prompt (133044 tokens) leaves no room to answer in the context (131072)', 'context_length', true],
    [input('synthetic', { httpStatus: 413 }), 'context_length', true],
    [input('synthetic', { httpStatus: 401 }), 'authentication', false],
    ['{"error":{"code":"invalid_api_key"}}', 'authentication', false],
    ['HTTP 429: overload', 'rate_limit', true],
    ['unexpected status 429 from service', 'rate_limit', true],
    [input('not available', { httpStatus: 429 }), 'rate_limit', true],
    ['{"error":{"code":"model_not_found"}}', 'model_not_found', false],
    ['The model custom-model does not exist', 'model_not_found', false],
    [input('Codex core disconnected with exit code 1', { source: 'core' }), 'core_disconnected', true],
    ['app-server connection closed', 'core_disconnected', true],
    [input('synthetic', { httpStatus: 403 }), 'permission', false],
    ['EPERM: operation not permitted', 'permission', false],
    ['This chat already has an active task', 'busy', false],
    [input('synthetic', { httpStatus: 503 }), 'network', true],
    ['fetch failed: ECONNREFUSED', 'network', true],
    ['{"error":{"status_code":502}}', 'network', true],
    [input('route missing', { httpStatus: 404 }), 'configuration', false],
    ['fatal: not a git repository', 'configuration', false],
    ['unrecognized synthetic condition', 'unknown', false],
  ]) assert.deepEqual(classifyDiagnostic(value), { category, retryable }, typeof value === 'string' ? value : JSON.stringify(value));
});

test('redacts secrets, credential fields, media, request bodies, URL credentials and user home paths', () => {
  const secret = 'key-custom/$+value=123';
  const nested = { error: { message: 'Access denied' }, password: 'private-password', accessToken: 'access-token-value', headers: { Authorization: 'Bearer bearer-value' }, requestBody: { messages: [{ content: 'PRIVATE REQUEST BODY' }] }, endpoint: 'https://alice:p4ss@example.test/v1?api_key=query-secret&model=custom', path: '/Users/alice/private/file.txt', windowsPath: 'C:\\Users\\alice\\private\\file.txt', actual: secret, media: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAE=' };
  const output = JSON.stringify(redactDiagnostics(nested, [secret]));
  for (const value of [secret, 'private-password', 'access-token-value', 'bearer-value', 'PRIVATE REQUEST BODY', 'alice', 'p4ss', 'query-secret', 'iVBORw0KGgo']) assert.ok(!output.includes(value), value);
  assert.ok(output.includes('example.test/v1'));
  assert.ok(output.includes('model=custom'));
  assert.ok(output.includes('Access denied'));
  const text = redactDiagnosticText(`Authorization: Bearer real-bearer API_KEY=real-api-key password='real-password' ${secret} ${encodeURIComponent(secret)} https://bob:private@example.test/?token=url-secret data:audio/wav;base64,UklGRmRhdGE= ${os.homedir()}/folder` , [secret]);
  for (const value of ['real-bearer', 'real-api-key', 'real-password', secret, encodeURIComponent(secret), 'bob', 'private@', 'url-secret', 'UklGRmRhdGE=', os.homedir()]) assert.ok(!text.includes(value), `${value}: ${text}`);
  const body = redactDiagnosticText(JSON.stringify({ error: { message: 'Useful error' }, content: [{ text: 'PRIVATE CHAT CONTENT' }], input: 'PRIVATE INPUT', api_key: 'PRIVATE KEY' }));
  assert.ok(body.includes('Useful error')); assert.ok(!body.includes('PRIVATE'));
  assert.ok(!JSON.stringify(redactDiagnostics({ type: 'input_image', data: 'PRIVATE IMAGE BYTES' })).includes('PRIVATE IMAGE BYTES'));
  const prefixed = redactDiagnosticText('upstream failed: {"error":{"message":"Useful error"},"messages":[{"content":"PRIVATE PROMPT"}]}');
  assert.ok(prefixed.includes('Useful error')); assert.ok(!prefixed.includes('PRIVATE PROMPT'));
});

test('stores private rotated logs, restores recent history and exports every retained file', () => {
  const directory = temp();
  try {
    const emitted = [];
    const store = new DiagnosticStore(directory, { maxBytes: 900, maxFiles: 3, maxEntries: 2, secrets: () => ['never-persist-this-secret'], onRecord: record => emitted.push(record) });
    for (let i = 0; i < 12; i++) store.record(input(`Entry ${i} never-persist-this-secret ${'diagnostic '.repeat(4)}`, { httpStatus: 503, requestId: `request-${i}`, threadId: 'test-thread' }));
    const files = fs.readdirSync(directory);
    assert.ok(files.length <= 3); assert.ok(files.length >= 2);
    for (const file of files) {
      assert.ok(fs.statSync(path.join(directory, file)).size <= 900);
      assert.ok(!fs.readFileSync(path.join(directory, file), 'utf8').includes('never-persist-this-secret'));
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(directory, file)).mode & 0o777, 0o600);
    }
    if (process.platform !== 'win32') assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    assert.equal(store.entries.length, 2); assert.equal(emitted.length, 12);
    const restored = new DiagnosticStore(directory, { maxBytes: 900, maxFiles: 3, maxEntries: 2 });
    assert.deepEqual(restored.records().map(record => record.id), store.records().map(record => record.id));
    const clone = restored.records(); clone[0].message = 'mutated'; assert.notEqual(restored.records()[0].message, 'mutated');
    const report = JSON.parse(restored.exportReport({ authorization: 'Bearer secret', requestBody: { input: 'PRIVATE PROMPT' }, safe: 'version-123' }));
    assert.equal(report.format, 'c0dex-diagnostics'); assert.ok(report.entries.length > 2); assert.equal(report.metadata.safe, 'version-123');
    assert.ok(!JSON.stringify(report).includes('PRIVATE PROMPT')); assert.ok(!JSON.stringify(report).includes('Bearer secret'));
    assert.equal(new Set(report.entries.map(record => record.id)).size, report.entries.length);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('rejects bodies and arbitrary input fields and tolerates damaged trailing records on restart', () => {
  const directory = temp();
  try {
    const store = new DiagnosticStore(directory);
    const record = store.record({ ...input('Useful error'), body: 'PRIVATE BODY', arbitrary: 'PRIVATE ARBITRARY' });
    assert.ok(!JSON.stringify(record).includes('PRIVATE'));
    const filename = path.join(directory, fs.readdirSync(directory)[0]);
    fs.appendFileSync(filename, '{incomplete');
    const restored = new DiagnosticStore(directory);
    assert.ok(restored.records().some(item => item.id === record.id));
    assert.equal(restored.storageError, undefined);
    const next = restored.record(input('New error after recovering a partial log line'));
    assert.ok(new DiagnosticStore(directory).records().some(item => item.id === next.id));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('enforces disk byte bounds with very large metadata and a single retained file', () => {
  const directory = temp();
  try {
    const store = new DiagnosticStore(directory, { maxBytes: 512, maxFiles: 1 });
    for (let i = 0; i < 3; i++) store.record(input('汉'.repeat(4000), Object.fromEntries(['method', 'requestId', 'providerId', 'model', 'threadId', 'turnId', 'details'].map(key => [key, '汉'.repeat(4000)]))));
    const files = fs.readdirSync(directory); assert.equal(files.length, 1);
    assert.ok(fs.statSync(path.join(directory, files[0])).size <= 512);
    assert.doesNotThrow(() => fs.readFileSync(path.join(directory, files[0]), 'utf8').trim().split('\n').forEach(line => JSON.parse(line)));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('filesystem and observer errors cannot fail application work or recurse', () => {
  const directory = temp();
  try {
    const blocked = path.join(directory, 'file'); fs.writeFileSync(blocked, 'not a directory');
    const store = new DiagnosticStore(blocked, { onRecord: () => { throw new Error('observer error'); } });
    assert.ok(store.storageError); assert.ok(store.records().some(record => record.message.includes('storage')));
    assert.doesNotThrow(() => store.record(input('The original error', { requestId: 'request-1' })));
    assert.ok(store.records().some(record => record.requestId === 'request-1'));
    assert.ok(store.records().length < 5);
    assert.doesNotThrow(() => JSON.parse(store.exportReport({ version: '1' })));
    fs.unlinkSync(blocked); fs.mkdirSync(blocked);
    store.record(input('Storage recovered'));
    assert.equal(store.storageError, undefined);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('stderr buffering prevents secrets split across chunks from ever reaching the log', () => {
  const directory = temp();
  try {
    const secret = 'sk-fully-private-secret'; const store = new DiagnosticStore(directory, { secrets: () => [secret] });
    const lines = [];
    const buffer = new DiagnosticLineBuffer(line => { lines.push(line); store.record(input(line, { source: 'core' })); });
    buffer.push('upstream failed Authorization: Bea');
    buffer.push('rer sk-fully-');
    assert.equal(store.records().length, 0); assert.equal(fs.readdirSync(directory).length, 0);
    buffer.push('private-secret\n');
    const utf8 = Buffer.from('中文错误\n'); buffer.push(utf8.subarray(0, 1)); buffer.push(utf8.subarray(1, 5)); buffer.push(utf8.subarray(5));
    buffer.push('last line'); buffer.flush();
    assert.equal(lines[1], '中文错误'); assert.equal(lines[2], 'last line');
    const stored = fs.readFileSync(path.join(directory, fs.readdirSync(directory)[0]), 'utf8');
    assert.ok(!stored.includes(secret)); assert.ok(!stored.includes('sk-fully-')); assert.ok(!stored.includes('private-secret')); assert.ok(stored.includes('REDACTED'));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('oversized stderr lines are wholly omitted instead of truncating a split credential', () => {
  const lines = []; const buffer = new DiagnosticLineBuffer(line => lines.push(line), { maxLineLength: 10 });
  buffer.push('prefix sk-'); buffer.push('secret-value'); buffer.push('\nnext\n'); buffer.push('another oversized final line'); buffer.flush();
  assert.deepEqual(lines, ['[Diagnostic line omitted: exceeds size limit]', 'next', '[Diagnostic line omitted: exceeds size limit]']);
});

test('exports metadata without crashing on cycles and never follows log symlinks', () => {
  const directory = temp();
  try {
    const victim = path.join(directory, 'private-key.txt'); fs.writeFileSync(victim, 'PRIVATE FILE');
    const logs = path.join(directory, 'logs'); fs.mkdirSync(logs);
    fs.symlinkSync(victim, path.join(logs, 'c0dex-diagnostics.log'));
    const store = new DiagnosticStore(logs);
    assert.ok(store.storageError);
    store.record(input('Cannot follow symlink'));
    assert.equal(fs.readFileSync(victim, 'utf8'), 'PRIVATE FILE');
    const metadata = { version: '1' }; metadata.self = metadata;
    const report = store.exportReport(metadata);
    assert.ok(report.includes('[Circular]')); assert.ok(!report.includes('PRIVATE FILE'));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

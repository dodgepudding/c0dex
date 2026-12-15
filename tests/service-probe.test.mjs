import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const bundle = await build({ stdin: { contents: "export {probeModelService} from './src/main/service-probe';export {DiagnosticStore} from './src/main/diagnostics';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'esm' });
const { probeModelService, DiagnosticStore } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('service check uses only GET models, keeps request ID, and redacts its upstream error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-probe-'));
  const key = 'private-test-key-for-probe'; const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers.authorization }); req.resume();
    res.setHeader('x-request-id', 'upstream-probe-id');
    if (req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'test-model' }] })); }
    else if (req.url === '/missing/models') { res.writeHead(404); res.end('Model list endpoint is unavailable'); }
    else if (req.url === '/echo/models') { res.setHeader('x-request-id', key); res.writeHead(401); res.end('invalid_api_key'); }
    else if (req.url === '/oversized/models') { res.writeHead(401); res.end('x'.repeat(16380) + key); }
    else { res.writeHead(401); res.end(JSON.stringify({ error: { message: `invalid_api_key ${key}` } })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const store = new DiagnosticStore(dir, { secrets: () => [key] });
  const profile = { id: 'test', name: 'test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, models: ['test-model'], defaultModel: 'test-model', hasApiKey: true, chatCompletionsCompat: false };
  try {
    const good = await probeModelService(profile, key, input => store.record(input));
    assert.equal(good.ok, true); assert.equal(good.httpStatus, 200); assert.equal(good.requestId, 'upstream-probe-id');
    const unavailable = await probeModelService({ ...profile, baseUrl: profile.baseUrl.replace('/v1', '/missing') }, key, input => store.record(input));
    assert.equal(unavailable.message, 'models_endpoint_unavailable');
    const denied = await probeModelService({ ...profile, baseUrl: profile.baseUrl.replace('/v1', '/denied') }, key, input => store.record(input));
    assert.equal(denied.ok, false); assert.equal(store.records().at(-1).category, 'authentication');
    const echoed = await probeModelService({ ...profile, baseUrl: profile.baseUrl.replace('/v1', '/echo') }, key, input => store.record(input));
    assert.ok(!JSON.stringify(echoed).includes(key), 'An upstream request ID cannot expose the credential to the renderer');
    await probeModelService({ ...profile, baseUrl: profile.baseUrl.replace('/v1', '/oversized') }, key, input => store.record(input));
    assert.ok(store.records().at(-1).details.includes('[Oversized error body omitted]'));
    assert.ok(!store.records().at(-1).details.includes(key.slice(0, 4)), 'Do not retain partial credentials at an error sampling boundary');
    assert.ok(requests.every(req => req.method === 'GET' && req.url.endsWith('/models')));
    assert.ok(requests.every(req => req.key === `Bearer ${key}`));
    const report = store.exportReport({}); assert.ok(report.includes('upstream-probe-id')); assert.ok(!report.includes(key));
  } finally { await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); }
});

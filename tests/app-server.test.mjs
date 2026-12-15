import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('pinned Codex core starts a thread with the configured custom provider', { timeout: 30000 }, async () => {
  const triple = process.platform === 'darwin'
    ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`
    : process.platform === 'win32'
      ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
      : `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
  const binary = path.resolve('build/codex/vendor', triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  assert.ok(fs.existsSync(binary), `Run npm run build first: ${binary}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-protocol-'));
  const project = path.join(temp, 'project');
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(temp, 'codex-home'));
  let receiveRequest;
  const received = new Promise(resolve => { receiveRequest = resolve; });
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      receiveRequest({ url: request.url, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() });
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'Mock API stopped the test request', type: 'invalid_request_error' } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const child = spawn(binary, [
    'app-server', '--listen', 'stdio://',
    '-c', 'model_provider="c0dex_custom"',
    '-c', 'model_providers.c0dex_custom.name="C0dex custom API"',
    '-c', `model_providers.c0dex_custom.base_url=${JSON.stringify(baseUrl)}`,
    '-c', 'model_providers.c0dex_custom.wire_api="responses"',
    '-c', 'model_providers.c0dex_custom.requires_openai_auth=false',
    '-c', 'model_providers.c0dex_custom.env_key="C0DEX_PROVIDER_API_KEY"',
    '-c', 'model="c0dex-test-model"',
  ], { env: { ...process.env, CODEX_HOME: path.join(temp, 'codex-home'), C0DEX_PROVIDER_API_KEY: 'test-secret-key' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  const pending = new Map();
  const notifications = [];
  let sequence = 0;
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.on('error', error => { for (const entry of pending.values()) entry.reject(error); pending.clear(); });
  child.on('exit', (code, signal) => {
    for (const entry of pending.values()) entry.reject(new Error(`Codex exited (${code ?? signal}): ${stderr}`));
    pending.clear();
  });
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line);
    if (message.id === undefined) { notifications.push(message); return; }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });
  function request(method, params) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  try {
    await request('initialize', { clientInfo: { name: 'c0dex-test', title: 'C0dex test', version: '0.1.0' }, capabilities: null });
    child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
    const result = await request('thread/start', { cwd: project, model: 'c0dex-test-model', modelProvider: 'c0dex_custom', sandbox: 'read-only', approvalPolicy: 'on-request' });
    assert.ok(result.thread.id);
    assert.equal(result.thread.modelProvider, 'c0dex_custom');
    assert.equal(result.thread.cwd, project);
    const clientUserMessageId = 'c0dex-message-regression';
    await request('turn/start', { threadId: result.thread.id, model: 'c0dex-test-secondary', effort: 'medium', clientUserMessageId, sandboxPolicy:{type:'dangerFullAccess'},approvalPolicy:'never', input: [{ type: 'text', text: 'Say hello', text_elements: [] }] });
    const outbound = await received;
    assert.equal(outbound.url, '/v1/responses');
    assert.equal(outbound.authorization, 'Bearer test-secret-key');
    assert.equal(JSON.parse(outbound.body).model, 'c0dex-test-secondary', 'The chat selection overrides the initial model on the actual API request');
    const rollouts=[];
    function findRollouts(directory) { for(const entry of fs.readdirSync(directory,{withFileTypes:true})) { const file=path.join(directory,entry.name);if(entry.isDirectory())findRollouts(file);else if(entry.name.endsWith('.jsonl'))rollouts.push(file); } }
    findRollouts(path.join(temp,'codex-home','sessions'));
    const contexts=rollouts.flatMap(file=>fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line))).filter(event=>event.type==='turn_context');
    assert.equal(contexts.at(-1).payload.approval_policy,'never');
    assert.equal(contexts.at(-1).payload.sandbox_policy.type,'danger-full-access');
    const echoed = notifications.filter(event => event.params?.threadId === result.thread.id && event.params?.item?.type === 'userMessage').map(event => event.params.item);
    assert.ok(echoed.length > 0, 'Core emits a user-message echo');
    assert.ok(echoed.every(item => item.clientId === clientUserMessageId), 'Core preserves the client correlation ID');
    assert.equal(new Set(echoed.map(item => item.id)).size, 1, 'Started/completed events refer to one canonical message');
  } catch (error) {
    error.message += `\nCodex stderr: ${stderr}`;
    throw error;
  } finally {
    // Let the server flush and release its SQLite handles before removing the Windows test home.
    const killTimer = setTimeout(() => child.kill(), 3000);
    child.stdin.end();
    try { await closed; } finally { clearTimeout(killTimer); }
    await new Promise(resolve => server.close(resolve));
    await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

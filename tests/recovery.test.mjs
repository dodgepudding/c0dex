import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
const bundle = await build({ entryPoints: ['src/main/recovery.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { retrySafeRead, RecoveryGate } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('a broken history transport is retried exactly once and restores its original result', async () => {
  let calls = 0; let reports = 0;
  const result = await retrySafeRead('thread/read', async () => { if (++calls === 1) throw new Error('Codex app-server exited (1)'); return { turns: ['saved history'] }; }, () => reports++);
  assert.deepEqual(result, { turns: ['saved history'] }); assert.equal(calls, 2); assert.equal(reports, 1);
  calls = 0;
  await assert.rejects(retrySafeRead('thread/list', async () => { calls++; throw new Error('EPIPE'); }), /EPIPE/);
  assert.equal(calls, 2);
});

test('tasks and writes can never be replayed by the read-retry helper', async () => {
  for (const method of ['turn/start', 'turn/interrupt', 'command/exec', 'thread/delete', 'thread/name/set', 'approval', 'file/write']) {
    let calls = 0;
    await assert.rejects(retrySafeRead(method, async () => { calls++; }), /read-only/);
    assert.equal(calls, 0);
  }
  for (const message of ['HTTP 401 invalid_api_key', 'model_not_found', 'context_length_exceeded']) {
    let calls = 0;
    await assert.rejects(retrySafeRead('thread/read', async () => { calls++; throw new Error(message); }));
    assert.equal(calls, 1);
  }
});

test('recovery refuses active work and concurrent attempts, and clears its gate after failure', async () => {
  const gate = new RecoveryGate(); let starts = 0;
  await assert.rejects(gate.run(() => true, async () => { starts++; }), /C0DEX_RECOVERY_busy/); assert.equal(starts, 0);
  let release;
  const pending = gate.run(() => false, () => new Promise(resolve => { release = resolve; }));
  assert.equal(gate.running, true);
  await assert.rejects(gate.run(() => false, async () => { starts++; }), /C0DEX_RECOVERY_busy/);
  release('restored'); assert.equal(await pending, 'restored'); assert.equal(gate.running, false);
  await assert.rejects(gate.run(() => false, async () => { throw new Error('startup failed'); }), /startup failed/);
  assert.equal(gate.running, false);
  assert.equal(await gate.run(() => false, async () => 'next attempt'), 'next attempt');
});

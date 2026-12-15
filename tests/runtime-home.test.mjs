import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';

async function load(entry) {
  const result = await build({entryPoints:[entry],bundle:true,write:false,format:'esm',platform:'node'});
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const { defaultRuntimeHome, normalizeRuntimeHome, initializeRuntimeHome, validateHomeChange, prepareHomeChange } = await load('src/main/runtime-home.ts');
const { LocalStore } = await load('src/main/store.ts');
const { CodexRpc } = await load('src/main/rpc.ts');

test('default home migrates only C0dex legacy state and survives subsequent startup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'c0dex-home-'));
  try {
    const userHome = path.join(root,'user'); fs.mkdirSync(userHome);
    const official = path.join(userHome,'.codex'); fs.mkdirSync(official); fs.writeFileSync(path.join(official,'official.txt'),'untouched');
    const legacy = path.join(root,'app-data','codex-home'); fs.mkdirSync(path.join(legacy,'sessions'),{recursive:true});
    fs.writeFileSync(path.join(legacy,'sessions','example.jsonl'),'history');
    fs.writeFileSync(path.join(legacy,'config.toml'),'custom configuration');
    const target = defaultRuntimeHome(userHome);
    assert.equal(normalizeRuntimeHome('~/.c0dex',userHome),normalizeRuntimeHome(target));
    const migrated = initializeRuntimeHome(null,legacy,target);
    assert.equal(fs.readFileSync(path.join(migrated,'sessions','example.jsonl'),'utf8'),'history');
    assert.equal(fs.readFileSync(path.join(legacy,'sessions','example.jsonl'),'utf8'),'history');
    assert.equal(fs.readFileSync(path.join(official,'official.txt'),'utf8'),'untouched');
    const store = new LocalStore(path.join(root,'preferences')); store.setRuntimeHome(migrated);
    const restarted = new LocalStore(path.join(root,'preferences'));
    assert.equal(initializeRuntimeHome(restarted.preferences.runtimeHome,legacy,target),migrated);
    assert.equal(fs.readFileSync(path.join(migrated,'config.toml'),'utf8'),'custom configuration');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('occupied targets, files, relative paths and nested migration do not overwrite data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'c0dex-home-'));
  try {
    const source = path.join(root,'source'); fs.mkdirSync(source); fs.writeFileSync(path.join(source,'history'),'original');
    const target = path.join(root,'existing'); fs.mkdirSync(target); fs.writeFileSync(path.join(target,'history'),'existing');
    assert.throws(()=>prepareHomeChange(source,target,true),/C0DEX_HOME_notEmpty/);
    assert.equal(fs.readFileSync(path.join(target,'history'),'utf8'),'existing');
    assert.throws(()=>validateHomeChange(source,path.join(source,'nested'),true),/C0DEX_HOME_overlap/);
    assert.throws(()=>validateHomeChange(source,root,true),/C0DEX_HOME_overlap/);
    assert.throws(()=>validateHomeChange(source,path.join(source,'history'),false),/C0DEX_HOME_notDirectory/);
    assert.throws(()=>normalizeRuntimeHome('relative/path'),/C0DEX_HOME_invalidPath/);
    prepareHomeChange(source,target,false);
    assert.equal(fs.readFileSync(path.join(target,'history'),'utf8'),'existing');
    assert.equal(initializeRuntimeHome(null,source,target),normalizeRuntimeHome(source));
    const fresh = path.join(root,'fresh'); prepareHomeChange(source,fresh,false);
    assert.deepEqual(fs.readdirSync(fresh),[]);
    assert.equal(fs.readFileSync(path.join(source,'history'),'utf8'),'original');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('migration relocates namespaced rollout paths and leaves external paths and source data intact', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-rollouts-')));
  try {
    const source = path.join(root, 'original');
    const target = path.join(root, 'new home');
    const file = path.join('sessions', 'sample.jsonl');
    const original = path.toNamespacedPath(path.join(source, file));
    const external = path.toNamespacedPath(path.join(root, 'other.jsonl'));
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, 'original data');
    fs.writeFileSync(external, 'external data');
    const db = new DatabaseSync(path.join(source, 'state_5.sqlite'));
    try {
      db.exec('CREATE TABLE threads (rollout_path TEXT)');
      db.prepare('INSERT INTO threads VALUES (?), (?)').run(original, external);
    } finally { db.close(); }
    prepareHomeChange(source, target, true);
    for (const [directory, expected] of [[target, path.join(normalizeRuntimeHome(target), file)], [source, original]]) {
      const copy = new DatabaseSync(path.join(directory, 'state_5.sqlite'), { readOnly: true });
      try {
        const paths = copy.prepare('SELECT rollout_path FROM threads ORDER BY rowid').all().map(row => row.rollout_path);
        assert.deepEqual(paths, [expected, external]);
        assert.equal(fs.readFileSync(paths[0], 'utf8'), 'original data');
      } finally { copy.close(); }
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('real core restores a migrated conversation without the original folder', {timeout:30000}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'c0dex-home-core-'));
  const source = path.join(root,'original'); fs.mkdirSync(source);
  const project = path.join(root,'project'); fs.mkdirSync(project);
  const target = path.join(root,'custom home');
  const triple = process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
  const binary = path.resolve('build/codex/vendor',triple,'bin',process.platform === 'win32' ? 'codex.exe' : 'codex');
  const server = http.createServer((request,response)=>{request.resume();response.writeHead(401,{'content-type':'application/json'});response.end(JSON.stringify({error:{message:'Local test only'}}));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const args = ['app-server','--listen','stdio://','-c','model_provider="c0dex_custom"','-c','model="migration-test"','-c','model_providers.c0dex_custom.name="Local test"','-c',`model_providers.c0dex_custom.base_url="http://127.0.0.1:${server.address().port}/v1"`,'-c','model_providers.c0dex_custom.wire_api="responses"','-c','model_providers.c0dex_custom.requires_openai_auth=false'];
  let client = new CodexRpc(binary,args,{...process.env,CODEX_HOME:source});
  try {
    await client.start();
    const started = await client.request('thread/start',{cwd:project,modelProvider:'c0dex_custom',model:'migration-test',sandbox:'read-only',approvalPolicy:'on-request'});
    const finished = new Promise(resolve=>{const listener=event=>{if(event.method==='turn/completed'){client.off('notification',listener);resolve();}};client.on('notification',listener);});
    await client.request('turn/start',{threadId:started.thread.id,input:[{type:'text',text:'Preserve this conversation',text_elements:[]}]});
    await finished;
    const before = await client.request('thread/read',{threadId:started.thread.id,includeTurns:true});
    assert.match(JSON.stringify(before.thread.turns),/Preserve this conversation/);
    await client.stop();
    prepareHomeChange(source,target,true);
    fs.renameSync(source,path.join(root,'original-backup'));
    client = new CodexRpc(binary,args,{...process.env,CODEX_HOME:target});
    await client.start();
    const restored = await client.request('thread/read',{threadId:started.thread.id,includeTurns:true});
    assert.match(JSON.stringify(restored.thread.turns),/Preserve this conversation/);
    const listed = await client.request('thread/list',{cwd:project,limit:100});
    assert.ok(listed.data.some(thread=>thread.id===started.thread.id));
    const resumed = await client.request('thread/resume',{threadId:started.thread.id,cwd:project,modelProvider:'c0dex_custom',model:'migration-test'});
    assert.match(JSON.stringify(resumed.thread.turns),/Preserve this conversation/);
  } finally {
    await client.stop();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

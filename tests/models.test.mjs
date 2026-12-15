import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
async function load(file) { const result=await build({entryPoints:[file],bundle:true,write:false,format:'esm',platform:'node'});return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`); }
const {normalizeModelIds,splitModelIds,selectedModelId}=await load('src/shared/model-settings.ts');
const {LocalStore}=await load('src/main/store.ts');

test('multiple model IDs preserve case, remove duplicates and support pasted lists',()=>{
 assert.deepEqual(normalizeModelIds([' model-a ','model-b','model-a','','MODEL-A']),['model-a','model-b','MODEL-A']);
 assert.deepEqual(splitModelIds('model-a\r\nmodel-b, model-c，model-a'),['model-a','model-b','model-c']);
});
test('display and request selection stays valid after default changes or model removal',()=>{
 assert.equal(selectedModelId(['a','b'],'','b'),'b');
 assert.equal(selectedModelId(['a','b'],'a','b'),'a');
 assert.equal(selectedModelId(['a','b'],'removed','b'),'b');
 assert.equal(selectedModelId(['a'],'removed','b'),'a');
 assert.equal(selectedModelId([],'removed','b'),'');
});
test('multiple models and the selected default survive saving and app restart',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'c0dex-models-'));
 try {
  const store=new LocalStore(directory);
  const provider={baseUrl:'https://example.test/v1',models:['one','two','three'],defaultModel:'two',hasApiKey:false,chatCompletionsCompat:false};
  store.setProvider(provider);
  const saved=new LocalStore(directory).preferences.provider;
  assert.deepEqual(saved,provider);
  assert.equal(selectedModelId(saved.models,'',saved.defaultModel),'two');
  assert.equal(selectedModelId(saved.models,'three',saved.defaultModel),'three');
 } finally { await rm(directory,{recursive:true,force:true}); }
});

test('independent service profiles persist, isolate same-address chats, and protect changed endpoints', async () => {
 const directory=await mkdtemp(path.join(os.tmpdir(),'c0dex-profiles-'));
 try {
  let store=new LocalStore(directory);
  const a={id:'service-a',name:'Work',baseUrl:'https://one.test/v1',models:['a','b'],defaultModel:'b',hasApiKey:true,chatCompletionsCompat:false};
  const b={id:'service-b',name:'Local',baseUrl:'https://one.test/v1',models:['c'],defaultModel:'c',hasApiKey:false,chatCompletionsCompat:true};
  store.saveProviderProfile(a); store.bindThread('chat-a');
  store.saveProviderProfile(b);
  assert.equal(store.preferences.activeProviderId,'service-a','saving another service keeps the active service');
  store.selectProvider('service-b'); store.bindThread('chat-b');
  assert.equal(store.isThreadBoundToCurrentProvider('chat-a'),false,'same endpoint with different credentials is a different service');
  store=new LocalStore(directory);
  assert.equal(store.preferences.activeProviderId,'service-b');
  assert.deepEqual(store.preferences.provider.models,['c']);
  assert.equal(store.threadProviderId('chat-a'),'service-a');
  store.selectProvider('service-a'); assert.ok(store.isThreadBoundToCurrentProvider('chat-a'));
  const before=store.preferences;
  store.saveProviderProfile({...a,baseUrl:'https://changed.test/v1'});
  assert.equal(store.threadProviderId('chat-a'),null,'existing history is never rebound to a different address');
  store.restoreProviders(before); assert.ok(store.isThreadBoundToCurrentProvider('chat-a'));
  store.deleteProvider('service-b'); assert.equal(store.threadProviderId('chat-b'),null);
  assert.equal(store.preferences.providerProfiles.length,1);
  assert.throws(()=>store.selectProvider('removed'),/missing/);
 } finally { await rm(directory,{recursive:true,force:true}); }
});

test('legacy single service and URL-bound chat migrate without changing their settings',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'c0dex-legacy-provider-'));
 try {
  const {writeFile}=await import('node:fs/promises');
  const provider={baseUrl:'https://legacy.test/v1',models:['original'],defaultModel:'original',hasApiKey:true,chatCompletionsCompat:true};
  await writeFile(path.join(directory,'state.json'),JSON.stringify({preferences:{provider},threadProviders:{history:provider.baseUrl}}));
  const store=new LocalStore(directory);
  assert.equal(store.preferences.activeProviderId,'legacy');
  assert.deepEqual(store.preferences.provider,provider);
  assert.equal(store.threadProviderId('history'),'legacy');
  store.setLanguage('zh');
  assert.equal(new LocalStore(directory).threadProviderId('history'),'legacy');
 } finally { await rm(directory,{recursive:true,force:true}); }
});

test('tool status symbols cover success, errors, running, waiting and cancellation',async()=>{
 const {activityState}=await load('src/shared/activity-status.ts');
 assert.equal(activityState('completed'),'completed');
 assert.equal(activityState('inProgress'),'running');
 assert.equal(activityState('failed'),'failed');
 assert.equal(activityState('completed',true),'failed');
 assert.equal(activityState('interrupted'),'canceled');
 assert.equal(activityState('declined'),'canceled');
 assert.equal(activityState('queued'),'waiting');
 assert.equal(activityState(),'unknown');
});

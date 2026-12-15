import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import http from 'node:http';

const bundle = await build({ stdin: { contents: "export { CodexRpc } from './src/main/rpc'; export { ChatCompletionsCompatServer } from './src/main/chat-completions-compat';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node' });
const { CodexRpc, ChatCompletionsCompatServer } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const fakeCore = `
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
 const value = JSON.parse(line);
 if (value.method === 'initialize') setTimeout(() => console.log(JSON.stringify({id:value.id,result:{}})),20);
 if (value.method === 'fail') console.log(JSON.stringify({id:value.id,error:{code:-32603,message:'synthetic permission denied'}}));
 if (value.method === 'malformed') { console.log('private-prompt-and-key-must-never-be-recorded'); console.log('null'); console.log(JSON.stringify({id:value.id,result:{}})); }
 if (value.method === 'stderr') { process.stderr.write('short line\\n'); process.stderr.write('key-' + 'x'.repeat(9000)); process.stderr.write('secret-end\\nnext line\\n'); console.log(JSON.stringify({id:value.id,result:{}})); }
 if (value.method === 'exit') process.exit(9);
});
`;

function makeCore() { return new CodexRpc(process.execPath, ['--input-type=module', '-e', fakeCore], { ...process.env }); }

test('RPC diagnostics retain request correlation without storing request bodies and connected follows initialization/exit', async () => {
 const core = makeCore(); const entries = []; core.on('diagnostic', value => entries.push(value));
 try {
  const started = core.start(); assert.equal(core.connected, false); await started; assert.equal(core.connected, true);
  await assert.rejects(core.request('fail', {threadId:'thread-a',turnId:'turn-b',model:'private-model',input:'private-prompt',apiKey:'synthetic-secret'}), /synthetic permission denied/);
  await assert.rejects(core.request('hang', {threadId:'thread-c',input:'another-private-prompt'}, 20), /hang timed out/);
  await core.request('malformed');
  const failure = entries.find(value => value.method === 'fail');
  assert.equal(failure.threadId,'thread-a'); assert.equal(failure.turnId,'turn-b'); assert.equal(failure.model,'private-model'); assert.match(failure.requestId,/^\d+$/);
  assert.match(entries.find(value => value.method === 'hang').details,/timed out/);
  assert.equal(entries.filter(value => value.message === 'Invalid app-server message omitted').length,2);
  assert.ok(!JSON.stringify(entries).includes('private-prompt')); assert.ok(!JSON.stringify(entries).includes('synthetic-secret'));
  await assert.rejects(core.request('exit', {threadId:'thread-exit'}), /exited \(9\)/);
  assert.equal(core.connected,false); assert.equal(core.hasPendingRequests,false);
  assert.ok(entries.some(value => value.source === 'core' && /exited/.test(value.details)));
  assert.equal(entries.find(value => value.method === 'exit').threadId,'thread-exit');
 } finally { await core.stop(); }
});

test('RPC stderr is buffered by line and oversized lines are completely omitted', async () => {
 const core = makeCore(); const stderr = []; core.on('stderr', value => stderr.push(value));
 try {
  await core.start(); await core.request('stderr');
  await new Promise(resolve => setTimeout(resolve,30));
  assert.ok(stderr.some(line => line.includes('short line'))); assert.ok(stderr.some(line => line.includes('next line')));
  assert.ok(stderr.some(line => line.includes('omitted'))); assert.ok(!stderr.join('').includes('secret-end')); assert.ok(!stderr.join('').includes('key-'));
 } finally { await core.stop(); }
 assert.equal(core.connected,false);
});

test('RPC startup failures reject cleanly and allow another explicit start attempt', async () => {
 const core = new CodexRpc('/definitely-missing-c0dex-test-binary', [], process.env); const entries = []; core.on('diagnostic', value => entries.push(value));
 await assert.rejects(core.start(),/ENOENT/); assert.equal(core.connected,false); assert.equal(core.hasPendingRequests,false);
 await assert.rejects(core.start(),/ENOENT/); assert.equal(entries.filter(value => value.source === 'core').length,2); await core.stop();
});

test('compatible HTTP failures preserve upstream status, request ID and error body without logging prompts or keys', async () => {
 const requests = []; const entries = [];
 const upstream = http.createServer((req,res) => { let text=''; req.on('data', chunk => text+=chunk); req.on('end', () => { requests.push(JSON.parse(text)); res.writeHead(429,{'content-type':'application/json','x-request-id':'upstream-request-429'}); res.end(JSON.stringify({error:{code:'rate_limit_exceeded',message:'Synthetic quota exhausted'}})); }); });
 await new Promise(resolve => upstream.listen(0,'127.0.0.1',resolve));
 const proxy = new ChatCompletionsCompatServer(() => `http://127.0.0.1:${upstream.address().port}/v1`, () => 'private-api-key', value => entries.push(value));
 try {
  await proxy.start(); const res = await fetch(`${proxy.baseUrl}/responses`,{method:'POST',headers:{authorization:`Bearer ${proxy.apiKey}`,'content-type':'application/json'},body:JSON.stringify({model:'model-a',input:'private-user-prompt'})});
  assert.equal(res.status,429); assert.equal(res.headers.get('x-request-id'),'upstream-request-429'); assert.match(res.headers.get('x-c0dex-request-id'),/^c0dex-/); assert.equal((await res.json()).error.code,'rate_limit_exceeded');
  assert.equal(entries.length,1); assert.equal(entries[0].httpStatus,429); assert.equal(entries[0].requestId,'upstream-request-429'); assert.equal(entries[0].model,'model-a'); assert.match(entries[0].details,/quota exhausted/);
  assert.ok(!JSON.stringify(entries).includes('private-user-prompt')); assert.ok(!JSON.stringify(entries).includes('private-api-key')); assert.equal(requests.length,1,'No automatic retry');
 } finally { await proxy.stop(); await new Promise(resolve => upstream.close(resolve)); }
});

test('compatible stream errors and nonstream HTTP 200 errors are diagnosed instead of becoming successful empty replies', async () => {
 const entries = [];
 const upstream = http.createServer((req,res) => { let text=''; req.on('data',chunk=>text+=chunk); req.on('end',()=>{ const value=JSON.parse(text); if(value.stream===false){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'model_not_found',message:'Synthetic missing model'}}));return;} res.writeHead(200,{'content-type':'text/event-stream','x-request-id':'stream-request'});res.end(`data: ${JSON.stringify({error:{code:value.model==='overflow'?'context_length_exceeded':'invalid_api_key',message:'Synthetic stream failure'}})}\n\n`); }); });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve)); const proxy = new ChatCompletionsCompatServer(()=>`http://127.0.0.1:${upstream.address().port}/v1`,()=>null,value=>entries.push(value));
 try {
  await proxy.start(); const send=(model,stream=true)=>fetch(`${proxy.baseUrl}/responses`,{method:'POST',headers:{authorization:`Bearer ${proxy.apiKey}`,'content-type':'application/json'},body:JSON.stringify({model,stream,input:'private-content'})});
  const stream = await (await send('auth')).text(); assert.match(stream,/event: error/); assert.match(stream,/invalid_api_key/); assert.ok(!stream.includes('response.completed'));
  const overflow = await (await send('overflow')).text(); assert.match(overflow,/event: response.failed/); assert.match(overflow,/context_length_exceeded/);
  const nonstream=await send('missing',false); assert.equal(nonstream.status,502); assert.equal((await nonstream.json()).error.code,'model_not_found');
  assert.equal(entries.length,3); assert.equal(entries[0].requestId,'stream-request'); assert.equal(entries[0].httpStatus,200); assert.match(entries[2].details,/model_not_found/); assert.ok(!JSON.stringify(entries).includes('private-content'));
 } finally { await proxy.stop(); await new Promise(resolve=>upstream.close(resolve)); }
});

test('compatible network failure is correlated and does not retry automatically', async () => {
 const entries=[];const upstream=http.createServer();await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));const port=upstream.address().port;await new Promise(resolve=>upstream.close(resolve));
 const proxy=new ChatCompletionsCompatServer(()=>`http://127.0.0.1:${port}/v1`,()=>null,value=>entries.push(value));
 try{await proxy.start();const res=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',headers:{authorization:`Bearer ${proxy.apiKey}`,'content-type':'application/json'},body:JSON.stringify({model:'offline',input:'private-content'})});assert.equal(res.status,502);await res.text();assert.equal(entries.length,1);assert.equal(entries[0].model,'offline');assert.match(entries[0].details,/ECONNREFUSED|fetch failed/);assert.ok(!JSON.stringify(entries).includes('private-content'));}finally{await proxy.stop();}
});

test('Stopping compatibility bridge cancels stalled requests without logging intentional aborts', async () => {
 const entries=[];let arrived;const reached=new Promise(resolve=>arrived=resolve);const upstream=http.createServer((req,res)=>{req.resume();arrived();});await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const proxy=new ChatCompletionsCompatServer(()=>`http://127.0.0.1:${upstream.address().port}/v1`,()=>null,value=>entries.push(value));
 try{await proxy.start();const pending=fetch(`${proxy.baseUrl}/responses`,{method:'POST',headers:{authorization:`Bearer ${proxy.apiKey}`,'content-type':'application/json'},body:JSON.stringify({model:'slow',input:'private-content'})}).catch(error=>error);await reached;await proxy.stop();assert.ok(await pending instanceof Error);assert.equal(entries.length,0);}finally{await proxy.stop();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));}
});

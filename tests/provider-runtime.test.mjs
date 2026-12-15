import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
const bundle = await build({entryPoints:['src/main/rpc.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {CodexRpc} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('switching custom API services isolates their addresses and keys, then restores the original chat', {timeout:45000}, async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'c0dex-provider-runtime-'));
 const project=path.join(temp,'project'); fs.mkdirSync(project);
 const home=path.join(temp,'home'); fs.mkdirSync(home);
 const triple=process.platform==='darwin'?`${process.arch==='arm64'?'aarch64':'x86_64'}-apple-darwin`:process.platform==='win32'?'x86_64-pc-windows-msvc':`${process.arch==='arm64'?'aarch64':'x86_64'}-unknown-linux-musl`;
 const binary=path.resolve('build/codex/vendor',triple,'bin',process.platform==='win32'?'codex.exe':'codex');
 const received=[[],[]]; const servers=[]; let client;
 try {
  for(let index=0;index<2;index++){
   const server=http.createServer((req,res)=>{
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
     received[index].push({url:req.url,key:req.headers.authorization,body:JSON.parse(body)});
     res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Synthetic endpoint: stop after inspecting request',type:'invalid_request_error'}}));
    });
   });
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);
  }
  async function connect(index,model){
   if(client)await client.stop();
   client=new CodexRpc(binary,['app-server','--listen','stdio://','-c','model_provider="c0dex_custom"','-c','model_providers.c0dex_custom.name="C0dex custom API"','-c',`model_providers.c0dex_custom.base_url="http://127.0.0.1:${servers[index].address().port}/v1"`,'-c','model_providers.c0dex_custom.stream_max_retries=0','-c','model_providers.c0dex_custom.request_max_retries=0','-c','model_providers.c0dex_custom.wire_api="responses"','-c','model_providers.c0dex_custom.requires_openai_auth=false','-c','model_providers.c0dex_custom.env_key="C0DEX_PROVIDER_API_KEY"','-c',`model="${model}"`],{...process.env,CODEX_HOME:home,C0DEX_PROVIDER_API_KEY:`synthetic-key-${index}`});
   await client.start();
  }
  async function turn(id,model,text){
   let done;
   const completed=new Promise(resolve=>done=resolve);
   const handler=event=>{if(event.method==='turn/completed'&&event.params.threadId===id){client.off('notification',handler);done();}};
   client.on('notification',handler);
   await client.request('turn/start',{threadId:id,model,input:[{type:'text',text,text_elements:[]}],approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}});
   await completed;
  }
  await connect(0,'alpha');
  const first=await client.request('thread/start',{cwd:project,modelProvider:'c0dex_custom',model:'alpha'});
  await turn(first.thread.id,'alpha','First service message');
  await connect(1,'beta');
  const second=await client.request('thread/start',{cwd:project,modelProvider:'c0dex_custom',model:'beta'});
  await turn(second.thread.id,'beta','Second service message');
  await connect(0,'alpha');
  const read=await client.request('thread/read',{threadId:first.thread.id,includeTurns:true});
  assert.ok(read.thread.turns.length,'prior chat history remains readable after a service switch');
  await client.request('thread/resume',{threadId:first.thread.id,cwd:project,modelProvider:'c0dex_custom',model:'alpha-secondary',approvalPolicy:'never',sandbox:'danger-full-access'});
  await turn(first.thread.id,'alpha-secondary','Continue first chat');
  assert.equal(received[0].length,2);assert.equal(received[1].length,1);
  assert.ok(received[0].every(item=>item.key==='Bearer synthetic-key-0'));
  assert.equal(received[1][0].key,'Bearer synthetic-key-1');
  assert.equal(received[0][1].body.model,'alpha-secondary');
  assert.equal(received[1][0].body.model,'beta');
  assert.ok(JSON.stringify(received[0][1].body.input).includes('First service message'));
  assert.ok(!JSON.stringify(received[0][1].body.input).includes('Second service message'));
 }finally{
  await client?.stop();
  await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
  fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 }
});

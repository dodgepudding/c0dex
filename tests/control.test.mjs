import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import os from 'node:os';
import {WebSocket} from 'ws';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const directory = await mkdtemp(path.resolve('.control-test-'));
try {
  // Bundle with the same module format as Electron to catch runtime dependency problems.
  await build({entryPoints:['src/main/control-bridge.ts'],outfile:path.join(directory,'bridge.mjs'),bundle:true,platform:'node',format:'esm',banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"}});
  const {ControlBridge,CONTROL_TOOLS,validateControlArguments} = await import(pathToFileURL(path.join(directory,'bridge.mjs')));
  await build({entryPoints:['src/main/rpc.ts'],outfile:path.join(directory,'rpc.mjs'),bundle:true,platform:'node',format:'esm'});
  const {CodexRpc} = await import(pathToFileURL(path.join(directory,'rpc.mjs')));

  test('control tool validation rejects invalid targets, unsafe URLs and arbitrary commands',()=>{
    for(const value of [{action:'navigate',tabId:1,url:'file:///etc/passwd'},{action:'new',url:'https://user:pass@example.com'},{action:'evaluate',tabId:1},{action:'click',tabId:1},{action:'key',tabId:1,key:'ExecuteScript'}]) assert.throws(()=>validateControlArguments('chrome_action',value));
    assert.throws(()=>validateControlArguments('computer_action',{action:'click',pid:-1,x:1,y:2}));
    assert.throws(()=>validateControlArguments('computer_action',{action:'type',pid:1,text:'hello',command:'bad'}));
    assert.throws(()=>validateControlArguments('computer_action',{action:'scroll',pid:1,deltaY:Infinity}));
    validateControlArguments('chrome_action',{action:'fill',tabId:3,selector:'input',text:'hello'});
    validateControlArguments('computer_action',{action:'click',pid:1,x:-100,y:200});
  });

  test('MCP authenticates, exposes tools, and returns recoverable operation errors',{timeout:10000},async()=>{
    const bridge=new ControlBridge(()=>CONTROL_TOOLS,async()=>{throw new Error('User denied');},()=>{});
    await bridge.start();const client=new Client({name:'test',version:'1'});
    try {
      assert.equal((await fetch(bridge.url,{method:'POST',body:'{}'})).status,403);
      assert.equal((await fetch(bridge.url,{method:'POST',headers:{Authorization:`Bearer ${bridge.token}`,Origin:'https://malicious.example'},body:'{}'})).status,403);
      await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url),{requestInit:{headers:{Authorization:`Bearer ${bridge.token}`}}}));
      assert.equal((await client.listTools()).tools.length,4);
      const result=await client.callTool({name:'chrome_tabs',arguments:{}});assert.equal(result.isError,true);assert.match(result.content[0].text,/User denied/);
    } finally {await client.close();await bridge.close();}
  });

  test('Chrome pairing authenticates and stopping rejects queued operations',{timeout:10000},async()=>{
    const bridge=new ControlBridge(()=>[],async()=>({content:[]}),()=>{});await bridge.start();
    let socket;
    try {
      const pairing=JSON.parse(bridge.pairing());socket=new WebSocket(pairing.url,{origin:'chrome-extension://test'});
      await new Promise((resolve,reject)=>{socket.once('open',()=>socket.send(JSON.stringify({token:pairing.token})));socket.once('message',resolve);socket.once('error',reject);});
      assert.equal(bridge.connected,true);
      socket.on('message',raw=>{const message=JSON.parse(String(raw));if(message.method==='tabs')socket.send(JSON.stringify({id:message.id,result:[{id:1}]}));});
      assert.deepEqual(await bridge.browser('tabs'),[{id:1}]);
      const pending=bridge.browser('action',{action:'read',tabId:1});const rejected=assert.rejects(pending,/stopped/);bridge.cancel();await rejected;
      bridge.pairing();assert.equal(bridge.connected,false);
    } finally {socket?.terminate();await bridge.close();}
  });

  test('bundled Codex app-server discovers authenticated C0dex control tools',{timeout:30000},async()=>{
    const triple=process.platform==='darwin'?`${process.arch==='arm64'?'aarch64':'x86_64'}-apple-darwin`:process.platform==='win32'?'x86_64-pc-windows-msvc':'x86_64-unknown-linux-musl';
    const binary=path.resolve('build/codex/vendor',triple,'bin',process.platform==='win32'?'codex.exe':'codex');
    const home=await mkdtemp(path.join(os.tmpdir(),'c0dex-control-core-'));
    const bridge=new ControlBridge(()=>CONTROL_TOOLS,async()=>({content:[{type:'text',text:'ok'}]}),()=>{});await bridge.start();
    const rpc=new CodexRpc(binary,['app-server','--listen','stdio://','-c',`mcp_servers.c0dex_control.url=${JSON.stringify(bridge.url)}`,'-c','mcp_servers.c0dex_control.bearer_token_env_var="C0DEX_CONTROL_TOKEN"','-c','mcp_servers.c0dex_control.enabled=true','-c','model_provider="custom"','-c','model_providers.custom.name="Test"','-c','model_providers.custom.base_url="http://127.0.0.1:1/v1"','-c','model_providers.custom.wire_api="responses"','-c','model_providers.custom.requires_openai_auth=false'],{...process.env,CODEX_HOME:home,C0DEX_CONTROL_TOKEN:bridge.token});
    try {
      await rpc.start();
      await rpc.request('thread/start',{cwd:home,model:'test',modelProvider:'custom',sandbox:'read-only',approvalPolicy:'on-request'});
      const result=await rpc.request('mcpServerStatus/list',{limit:100});
      const server=result.data.find(item=>item.name==='c0dex_control');
      assert.ok(server,JSON.stringify(result));
      const names=Object.values(server.tools).map(tool=>tool.name);
      for(const tool of CONTROL_TOOLS)assert.ok(names.includes(tool.name),JSON.stringify(server));
    } finally {await rpc.stop();await bridge.close();await rm(home,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
  });
} finally {
  // Imported code is in memory; tests hold no files from this directory.
  await rm(directory,{recursive:true,force:true});
}

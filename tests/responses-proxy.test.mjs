import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import http from 'node:http';
import { once } from 'node:events';

const bundle=await build({entryPoints:['src/main/responses-proxy.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const { ResponsesProxyServer }=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const close=server=>new Promise(resolve=>server.close(resolve));
const send=(proxy,input,options={})=>fetch(`${proxy.baseUrl}${options.path??'/responses'}`,{method:'POST',headers:{authorization:`Bearer ${proxy.apiKey}`,'content-type':'application/json'},body:JSON.stringify(input),redirect:'manual'});

test('Responses diagnostics proxy preserves response bytes, routes compact requests, and replaces only local credentials',async()=>{
 const received=[];const entries=[];const stream=Buffer.from('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"中文🚀"}\n\nevent: response.completed\ndata: {"type":"response.completed"}\n\n');
 const upstream=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{received.push({path:req.url,key:req.headers.authorization,body});res.writeHead(200,{'content-type':'text/event-stream','x-request-id':'native-stream-id'});res.write(stream.subarray(0,99));res.write(stream.subarray(99,102));res.end(stream.subarray(102));});});await listen(upstream);
 const proxy=new ResponsesProxyServer(()=>`http://127.0.0.1:${upstream.address().port}/custom/v1`,()=> 'real-provider-secret',value=>entries.push(value));
 try{await proxy.start();const input={model:'custom-model',input:'private-prompt',stream:true};const response=await send(proxy,input);assert.equal(response.status,200);assert.equal(response.headers.get('x-request-id'),'native-stream-id');assert.deepEqual(Buffer.from(await response.arrayBuffer()),stream);
 const compact=await send(proxy,{...input,stream:false},{path:'/responses/compact'});assert.deepEqual(Buffer.from(await compact.arrayBuffer()),stream);
 assert.deepEqual(received.map(value=>value.path),['/custom/v1/responses','/custom/v1/responses/compact']);assert.ok(received.every(value=>value.key==='Bearer real-provider-secret'));assert.equal(received[0].body,JSON.stringify(input));assert.equal(entries.length,0);
 const unauthorized=await fetch(`${proxy.baseUrl}/responses`,{method:'POST',body:'{}'});assert.equal(unauthorized.status,401);await unauthorized.text();assert.equal(received.length,2);
 }finally{await proxy.stop();await close(upstream);}
});

test('Responses HTTP errors retain exact status/body and bounded diagnostic details with model and request correlation',async()=>{
 const entries=[];const body=JSON.stringify({error:{code:'invalid_api_key',message:'Synthetic permission denial '+ 'x'.repeat(20000)}});
 const upstream=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(401,{'content-type':'application/json','x-request-id':'native-request-401'});res.end(body);});});await listen(upstream);
 const proxy=new ResponsesProxyServer(()=>`http://127.0.0.1:${upstream.address().port}/v1`,()=> 'private-api-key',value=>entries.push(value));
 try{await proxy.start();const response=await send(proxy,{nested:{model:'not-the-actual-model'},input:'private-user-prompt',model:'actual-model'});assert.equal(response.status,401);assert.equal(await response.text(),body);assert.equal(entries.length,1);assert.equal(entries[0].httpStatus,401);assert.equal(entries[0].model,'actual-model');assert.equal(entries[0].requestId,'native-request-401');assert.match(entries[0].details,/HTTP 401/);assert.match(entries[0].details,/body omitted: exceeds 16 KB/);assert.ok(entries[0].details.length<17000);assert.ok(!JSON.stringify(entries).includes('private-user-prompt'));assert.ok(!JSON.stringify(entries).includes('private-api-key'));}finally{await proxy.stop();await close(upstream);}
});

test('Responses stream failures are observed without modifying events or storing successful deltas',async()=>{
 const entries=[];const bytes=Buffer.from(`data: ${JSON.stringify({type:'response.output_text.delta',delta:'private-successful-reply'})}\n\ndata: ${JSON.stringify({type:'response.failed',response:{output:[{text:'private-successful-reply'}],error:{code:'context_length_exceeded',message:'Synthetic overflow'}}})}\n\n`);
 const upstream=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(200,{'content-type':'text/event-stream'});for(let i=0;i<bytes.length;i+=7)res.write(bytes.subarray(i,i+7));res.end();});});await listen(upstream);const proxy=new ResponsesProxyServer(()=>`http://127.0.0.1:${upstream.address().port}/v1`,()=>null,value=>entries.push(value));
 try{await proxy.start();const response=await send(proxy,{model:'stream-model',input:'private-prompt'});assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);assert.equal(entries.length,1);assert.equal(entries[0].httpStatus,200);assert.equal(entries[0].model,'stream-model');assert.match(entries[0].details,/context_length_exceeded/);assert.ok(!JSON.stringify(entries).includes('private-successful-reply'));}finally{await proxy.stop();await close(upstream);}
});

test('Responses proxy does not follow upstream redirects or retry failed connections',async()=>{
 const entries=[];let redirected=0;const destination=http.createServer((req,res)=>{redirected++;res.end('should not be contacted');});await listen(destination);
 const upstream=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(302,{location:`http://127.0.0.1:${destination.address().port}/different-origin`});res.end('redirect body');});});await listen(upstream);const port=upstream.address().port;const proxy=new ResponsesProxyServer(()=>`http://127.0.0.1:${port}/v1`,()=> 'real-secret',value=>entries.push(value));
 try{await proxy.start();const response=await send(proxy,{model:'redirect-model',input:'private-content'});assert.equal(response.status,302);assert.equal(await response.text(),'redirect body');assert.equal(redirected,0);assert.equal(entries[0].httpStatus,302);await close(upstream);const failed=await send(proxy,{model:'offline',input:'private-content'});assert.equal(failed.status,502);await failed.text();assert.equal(entries.length,2);assert.equal(entries[1].model,'offline');assert.match(entries[1].details,/ECONNREFUSED/);}finally{await proxy.stop();if(upstream.listening)await close(upstream);await close(destination);}
});

test('Responses requests stream past the compatibility bridge old 32 MB cap without buffering whole attachments',async()=>{
 let received=0;const upstream=http.createServer((req,res)=>{req.on('data',chunk=>received+=chunk.length);req.on('end',()=>{res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');});});await listen(upstream);const proxy=new ResponsesProxyServer(()=>`http://127.0.0.1:${upstream.address().port}/v1`,()=>null);
 try{await proxy.start();const url=new URL(`${proxy.baseUrl}/responses`);const request=http.request(url,{method:'POST',headers:{authorization:`Bearer ${proxy.apiKey}`,'content-type':'application/json'}});const responseReady=once(request,'response');request.write('{"model":"multimodal","input":"');const chunk=Buffer.alloc(512*1024,65);for(let i=0;i<66;i++){if(!request.write(chunk))await once(request,'drain');}request.end('"}');const [response]=await responseReady;let body='';for await(const part of response)body+=part;assert.equal(response.statusCode,200);assert.equal(body,'{"ok":true}');assert.ok(received>32*1024*1024);}finally{await proxy.stop();await close(upstream);}
});

test('Stopping Responses proxy cancels in-flight requests promptly without recording intentional aborts',async()=>{
 const entries=[];let arrived;const reached=new Promise(resolve=>arrived=resolve);const upstream=http.createServer((req,res)=>{req.resume();arrived();});await listen(upstream);const proxy=new ResponsesProxyServer(()=>`http://127.0.0.1:${upstream.address().port}/v1`,()=>null,value=>entries.push(value));
 try{await proxy.start();const pending=send(proxy,{model:'slow',input:'private-content'}).catch(error=>error);await reached;await proxy.stop();assert.ok(await pending instanceof Error);assert.equal(entries.length,0);}finally{await proxy.stop();upstream.closeAllConnections();await close(upstream);}
});

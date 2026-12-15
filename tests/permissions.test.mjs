import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import path from 'node:path';
const built=await build({entryPoints:['src/main/permissions.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {permissionSettings,SessionApprovals,approvalResponse}=await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
test('permission selector maps full access to no core approval and restrictive modes back to sandbox',()=>{
 assert.deepEqual(permissionSettings('danger-full-access'),{mode:'danger-full-access',approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}});
 assert.equal(permissionSettings('workspace-write').approvalPolicy,'on-request');
 assert.equal(permissionSettings('workspace-write').sandboxPolicy.networkAccess,false);
 assert.equal(permissionSettings('read-only').sandboxPolicy.type,'readOnly');
 assert.throws(()=>permissionSettings('invalid'));
});
test('session command grants cover similar commands but not other chats, folders or network approvals',()=>{
 const cache=new SessionApprovals();const request={id:1,method:'item/commandExecution/requestApproval',params:{threadId:'chat1',cwd:path.resolve('/project'),kind:'command',command:'first'}};
 cache.remember(request);
 assert.equal(cache.allows({...request,id:2,params:{...request.params,command:'second'}}),true);
 for(const changes of [{threadId:'chat2'},{cwd:path.resolve('/elsewhere')},{kind:'stdin'},{networkApprovalContext:{host:'example.com'}}])assert.equal(cache.allows({...request,params:{...request.params,...changes}}),false);
 assert.equal(cache.allows({...request,method:'mcpServer/elicitation/request'}),false);
 cache.clear('chat1');assert.equal(cache.allows(request),false);
});
test('file grants and permission responses use the current protocol scope',()=>{
 const cache=new SessionApprovals();const request={id:1,method:'item/fileChange/requestApproval',params:{threadId:'chat'}};
 cache.remember(request);assert.equal(cache.allows({...request,id:2}),true);
 assert.equal(cache.allows({...request,params:{threadId:'chat',grantRoot:path.resolve('/another')}}),false);
 const permission={id:2,method:'item/permissions/requestApproval',params:{permissions:{network:{enabled:true},fileSystem:null}}};
 assert.deepEqual(approvalResponse(permission,'acceptForSession'),{permissions:{network:{enabled:true}},scope:'session'});
 assert.deepEqual(approvalResponse(permission,'decline'),{permissions:{},scope:'turn'});
 assert.equal(approvalResponse({id:3,method:'mcpServer/elicitation/request',params:{}},'acceptForSession').action,'accept');
});
test('Mac control runs permission checks in the host process, without a separate helper identity',{skip:process.platform!=='darwin'},async()=>{
 const {default:koffi}=await import('koffi');
 const library=koffi.load(path.resolve('build/control/native/libc0dex-control.dylib'));
 const call=library.func('char *! c0dex_control(const char *input)');
 for(let i=0;i<5;i++) {const status=JSON.parse(call(JSON.stringify({action:'status'})));assert.equal(status.pid,process.pid);assert.equal(typeof status.accessibility,'boolean');assert.equal(typeof status.screenRecording,'boolean');}
 assert.match(JSON.parse(call('{"action":"unknown"}')).error,/permission|Unsupported|running/i);
});

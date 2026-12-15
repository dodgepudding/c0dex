import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { build } from 'esbuild';

const bundle=await build({entryPoints:['src/main/automations.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'electron-test-notifications',setup(builder){builder.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'test'}));builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export class Notification { static isSupported() { return false; } }',loader:'js'}));}}]});
const { AutomationScheduler }=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const automation={id:'scheduled-1',name:'Test task',projectPath:'/synthetic-project',cron:'0 0 * * *',prompt:'private task text',enabled:true};
function fixture(mode='normal'){
 const updates=[];const failures=[];const rpc=new EventEmitter();let markStarted;const turnStarted=new Promise(resolve=>markStarted=resolve);
 rpc.start=async()=>{};rpc.request=async(method)=>{if(method==='thread/start')return{thread:{id:'thread-1'}};assert.equal(method,'turn/start');markStarted();if(mode==='pending-start')return new Promise(()=>{});if(mode==='reject-start')throw new Error('Synthetic start failure');return{turn:{id:'turn-1'}};};
 const store={preferences:{provider:{baseUrl:'http://synthetic.invalid/v1',defaultModel:'test-model'}},automations:[],updateAutomation:(id,patch)=>updates.push(patch),bindThread:()=>{}};
 const scheduler=new AutomationScheduler(store,rpc,()=>{},(error,threadId)=>failures.push({error,threadId}));return{rpc,scheduler,updates,failures,turnStarted};
}

test('scheduled task exits its wait immediately after core disconnection and allows reconnect', {timeout:2000},async()=>{
 const value=fixture();const running=value.scheduler.run(automation);await value.turnStarted;assert.equal(value.scheduler.isRunning,true);value.rpc.emit('disconnected','Synthetic core exit');await running;assert.equal(value.scheduler.isRunning,false);assert.equal(value.updates.at(-1).lastStatus,'failed');assert.equal(value.failures.length,1);assert.equal(value.failures[0].threadId,'thread-1');assert.match(value.failures[0].error.message,/Synthetic core exit/);assert.equal(value.rpc.listenerCount('notification'),0);assert.equal(value.rpc.listenerCount('disconnected'),0);
});

test('scheduled task releases its active guard when core exits before turn/start returns',{timeout:2000},async()=>{
 const value=fixture('pending-start');const running=value.scheduler.run(automation);await value.turnStarted;value.rpc.emit('disconnected','Exit before response');await running;assert.equal(value.scheduler.isRunning,false);assert.equal(value.failures.length,1);assert.equal(value.rpc.listenerCount('notification'),0);assert.equal(value.rpc.listenerCount('disconnected'),0);
});

test('stopping scheduled triggers preserves a legitimately running turn until completion',{timeout:2000},async()=>{
 const value=fixture();const running=value.scheduler.run(automation);await value.turnStarted;value.scheduler.stop();assert.equal(value.scheduler.isRunning,true);value.rpc.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});await running;assert.equal(value.scheduler.isRunning,false);assert.equal(value.updates.at(-1).lastStatus,'completed');assert.equal(value.failures.length,0);assert.equal(value.rpc.listenerCount('disconnected'),0);
});

test('start request failures clean up completion listeners without replaying tasks',{timeout:2000},async()=>{
 const value=fixture('reject-start');await value.scheduler.run(automation);assert.equal(value.scheduler.isRunning,false);assert.equal(value.updates.at(-1).lastStatus,'failed');assert.equal(value.failures.length,1);assert.equal(value.rpc.listenerCount('notification'),0);assert.equal(value.rpc.listenerCount('disconnected'),0);
});

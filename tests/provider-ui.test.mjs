import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
const result=await build({stdin:{contents:`
 import React from 'react';
 import {renderToStaticMarkup} from 'react-dom/server';
 import ActivityStatus from './src/renderer/ActivityStatus';
 import ProviderSettings from './src/renderer/ProviderSettings';
 import ThreadActionDialog from './src/renderer/ThreadActionDialog';
 import {getTexts} from './src/renderer/i18n';
 export function threadDialog(action){ return renderToStaticMarkup(React.createElement(ThreadActionDialog,{action,thread:{id:'target',name:'My saved chat',preview:'Old preview'},t:getTexts('zh'),onClose:()=>{},onSubmit:async()=>{}})); }
 export function status(status,error,language){ return renderToStaticMarkup(React.createElement(ActivityStatus,{status,error,t:getTexts(language)})); }
 export function profiles(state){ return renderToStaticMarkup(React.createElement(ProviderSettings,{state,t:getTexts('zh'),onSaved:()=>{},onSelect:async()=>{},onClose:()=>{}})); }
`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'esm',platform:'node',banner:{js:`import {createRequire} from 'node:module'; const require=createRequire(${JSON.stringify(new URL('../package.json',import.meta.url).pathname)});`}});
const ui=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
test('activity icons expose localized hover and screen-reader descriptions without visible status words',()=>{
 for(const [value,description] of [['completed','已完成'],['inProgress','执行中'],['failed','失败'],['interrupted','已取消'],['pending','等待中']]){
  const markup=ui.status(value,false,'zh');
  assert.ok(markup.includes('role="img"'));
  assert.ok(markup.includes(`aria-label="${description}"`));
  assert.ok(markup.includes(`title="${description}"`));
  assert.ok(markup.includes('<svg'));
  assert.ok(!markup.includes(`>${description}<`));
 }
 assert.ok(ui.status('completed',true,'en').includes('aria-label="Failed"'));
});
test('service editor lists saved services, selects the active draft, and never renders a saved credential',()=>{
 const first={id:'first',name:'Work service',baseUrl:'https://first.test/v1',models:['model-a','model-b'],defaultModel:'model-b',hasApiKey:true,chatCompletionsCompat:false};
 const second={...first,id:'second',name:'Local service',baseUrl:'http://localhost:1234/v1',hasApiKey:false};
 const markup=ui.profiles({preferences:{provider:first,providerProfiles:[first,second],activeProviderId:'first'}});
 assert.ok(markup.includes('role="dialog"'));
 assert.ok(markup.includes('Work service'));
 assert.ok(markup.includes('Local service'));
 assert.ok(markup.includes('新增服务'));
 assert.ok(markup.includes('已保存，留空则保留'));
 assert.match(markup,/<input[^>]*type="password"[^>]*value=""/);
 assert.match(markup,/<option value="model-b" selected="">/);
});

test('chat dialogs show the clicked chat name and require explicit confirmation for deletion', () => {
 const rename = ui.threadDialog('rename');
 assert.ok(rename.includes('role="dialog"')); assert.ok(rename.includes('aria-modal="true"'));
 assert.ok(rename.includes('value="My saved chat"')); assert.match(rename, /maxLength="200"/i);
 const remove = ui.threadDialog('delete');
 assert.ok(remove.includes('My saved chat')); assert.ok(remove.includes('无法撤销'));
 assert.ok(remove.includes('项目文件会保留')); assert.match(remove, /type="submit"[^>]*>删除/);
});

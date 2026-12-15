import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const result=await build({entryPoints:['src/main/credentials.ts'],bundle:true,write:false,format:'esm',platform:'node',plugins:[{
 name:'test-secure-storage',setup(build){
  build.onResolve({filter:/^electron$/},()=>({path:'secure-storage',namespace:'test'}));
  build.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`export const safeStorage={isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from('encrypted:'+text),decryptString:buffer=>buffer.toString().slice(10)};`}));
 }
}]});
const {CredentialStore}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
test('per-service encrypted credential files preserve the legacy key and delete only the selected key',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'c0dex-keys-'));
 try {
  fs.writeFileSync(path.join(directory,'provider-key.enc'),'encrypted:legacy-secret',{mode:0o600});
  let credentials=new CredentialStore(directory);
  assert.equal(credentials.read('legacy'),'legacy-secret');
  assert.equal(fs.existsSync(path.join(directory,'provider-key.enc')),false);
  credentials.write('other-secret','other');
  credentials=new CredentialStore(directory);
  assert.equal(credentials.read('legacy'),'legacy-secret');
  assert.equal(credentials.read('other'),'other-secret');
  assert.equal(credentials.read(null),null);
  assert.equal(credentials.read('absent'),null);
  assert.throws(()=>credentials.write('secret','../outside'),/Invalid/);
  assert.throws(()=>credentials.clear('../../outside'),/Invalid/);
  credentials.clear('other');
  assert.equal(credentials.read('other'),null);
  assert.equal(credentials.read('legacy'),'legacy-secret');
  if(process.platform!=='win32')assert.equal(fs.statSync(path.join(directory,'provider-legacy.enc')).mode & 0o077,0);
 } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

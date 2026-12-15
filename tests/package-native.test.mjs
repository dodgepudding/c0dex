import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { prepareKoffiRuntime, prepareCanvasRuntime } from '../scripts/native-runtime.mjs';

test('packaged Koffi loads from extra resources without its optional node_modules package', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-native-package-'));
  try {
    const resources = path.join(folder, 'resources');
    prepareKoffiRuntime({outputDirectory: path.join(resources, 'koffi')});
    const config = JSON.parse(fs.readFileSync('package.json','utf8'));
    assert.ok(config.build.extraResources.some(item => item.from === 'build/koffi' && item.to === 'koffi'));
    const isolated = path.join(folder, 'node_modules/koffi');
    fs.cpSync('node_modules/koffi', isolated, {recursive:true});
    // No @koromix package or development build path exists in this tree.
    const source = `Object.defineProperty(process,'resourcesPath',{value:${JSON.stringify(resources)}});const {default:koffi}=await import(${JSON.stringify(pathToFileURL(path.join(isolated,'index.js')).href)});console.log(koffi.version);`;
    const output = execFileSync(process.execPath, ['--input-type=module','-e',source], {cwd:folder,encoding:'utf8',timeout:15000});
    assert.equal(output.trim(),JSON.parse(fs.readFileSync('node_modules/koffi/package.json','utf8')).version);
    assert.ok(fs.existsSync(path.join(resources,'koffi/LICENSE.txt')));
  } finally {fs.rmSync(folder,{recursive:true,force:true});}
});

test('missing target native runtime stops packaging before an incomplete app is produced', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'c0dex-native-missing-'));
  try {
    assert.throws(()=>prepareKoffiRuntime({modulesDirectory:folder,outputDirectory:path.join(folder,'out')}),/Missing native Koffi runtime/);
    assert.equal(fs.existsSync(path.join(folder,'out')),false);
  } finally {fs.rmSync(folder,{recursive:true,force:true});}
});

test('packaged Canvas resolves its loader and native binding without development node_modules', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-canvas-package-'));
  try {
    const resources = path.join(folder, 'resources');
    prepareCanvasRuntime({ outputDirectory: path.join(resources, 'node_modules') });
    const config = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    assert.ok(config.build.extraResources.some(item => item.from === 'build/native-node-modules' && item.to === 'node_modules'));
    const script = `const {createRequire}=require('node:module');const r=createRequire(${JSON.stringify(path.join(resources, 'app.asar/dist-electron/main/index.js'))});const canvas=r('@napi-rs/canvas');const png=canvas.createCanvas(2,2).toBuffer('image/png');if(png.subarray(1,4).toString()!=='PNG')throw Error('Invalid PNG');console.log('Canvas loaded');`;
    assert.equal(execFileSync(process.execPath, ['-e', script], { cwd: folder, encoding: 'utf8', timeout: 15000 }).trim(), 'Canvas loaded');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('missing Canvas runtime fails before changing an existing packaged runtime', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-canvas-missing-'));
  try {
    const outputDirectory = path.join(folder, 'out'); fs.mkdirSync(outputDirectory); fs.writeFileSync(path.join(outputDirectory, 'keep'), 'existing runtime');
    assert.throws(() => prepareCanvasRuntime({ modulesDirectory: path.join(folder, 'missing'), outputDirectory }), /Missing Canvas runtime/);
    assert.equal(fs.readFileSync(path.join(outputDirectory, 'keep'), 'utf8'), 'existing runtime');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

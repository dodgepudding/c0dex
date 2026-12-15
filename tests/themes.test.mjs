import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

async function load(file) {
  const built = await build({entryPoints:[file],bundle:true,write:false,format:'esm',platform:'node'});
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
}
const { THEMES, THEME_IDS, DEFAULT_THEME, getTheme, isThemeId, terminalTheme } = await load('src/shared/themes.ts');
const { LocalStore } = await load('src/main/store.ts');

function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(value => parseInt(value,16)/255).map(value => value <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4);
  return rgb[0]*.2126 + rgb[1]*.7152 + rgb[2]*.0722;
}
function contrast(a,b) {
  const [bright,dark] = [luminance(a),luminance(b)].sort((a,b)=>b-a);
  return (bright+.05)/(dark+.05);
}

test('eight full palettes provide readable text and primary buttons', () => {
  assert.equal(THEMES.length,8);
  assert.deepEqual(THEMES.map(theme=>theme.id),THEME_IDS);
  for (const theme of THEMES) {
    const c = theme.colors;
    for (const surface of [c.background,c.sidebar,c.surface,c.elevated,c.selected]) {
      assert.ok(contrast(c.text,surface)>=4.5, `${theme.id}: text contrast`);
      assert.ok(contrast(c.secondary,surface)>=4.5, `${theme.id}: secondary contrast`);
    }
    assert.ok(contrast(c.onAccent,c.accent)>=4.5, `${theme.id}: button contrast`);
    const terminal = terminalTheme(theme);
    assert.equal(terminal.background,c.background);
    assert.equal(terminal.foreground,c.text);
  }
  assert.equal(isThemeId('invalid'),false);
  assert.equal(getTheme('invalid').id,DEFAULT_THEME);
});

test('legacy preferences migrate safely and all themes survive restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(),'c0dex-themes-'));
  try {
    const preferences = {language:'zh',recentProjects:['/sample'],lastProject:'/sample',provider:{baseUrl:'https://custom.example/v1',models:['custom'],defaultModel:'custom',hasApiKey:true,chatCompletionsCompat:false}};
    const automations = [{id:'existing'}];
    const threadProviders = {thread:'https://custom.example/v1'};
    await writeFile(path.join(directory,'state.json'),JSON.stringify({preferences,automations,threadProviders}));
    const store = new LocalStore(directory);
    assert.equal(store.preferences.theme,DEFAULT_THEME);
    for (const id of THEME_IDS) {
      store.setTheme(id);
      const restarted = new LocalStore(directory);
      assert.equal(restarted.preferences.theme,id);
      assert.deepEqual(restarted.preferences.provider,preferences.provider);
      assert.deepEqual(restarted.preferences.recentProjects,preferences.recentProjects);
      assert.equal(restarted.preferences.language,'zh');
      assert.deepEqual(restarted.automations,automations);
      assert.equal(restarted.isThreadBoundToCurrentProvider('thread'),true);
    }
    const previous = await readFile(path.join(directory,'state.json'),'utf8');
    assert.throws(()=>store.setTheme('invalid'),/Invalid theme/);
    assert.equal(await readFile(path.join(directory,'state.json'),'utf8'),previous);
    const corrupted = JSON.parse(previous);
    corrupted.preferences.theme='invalid';
    await writeFile(path.join(directory,'state.json'),JSON.stringify(corrupted));
    assert.equal(new LocalStore(directory).preferences.theme,DEFAULT_THEME);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

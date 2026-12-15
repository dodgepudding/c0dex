// Stage a self-contained Pages site. No npm install or desktop build needed.
import { copyFile, mkdir, readFile, writeFile, lstat, readdir, mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const src = fileURLToPath(new URL('../docs/',import.meta.url));
const repo = process.env.GITHUB_REPOSITORY;
const base = process.env.PAGES_BASE_URL;
const out = process.argv[2] ? path.resolve(process.argv[2]) : await mkdtemp(path.join(os.tmpdir(),'c0dex-pages-'));
assert(!out.startsWith(path.resolve(src)),'Use a separate staging directory');
await mkdir(out,{recursive:true});
assert.equal((await readdir(out)).length,0,'Choose an empty directory for Pages');
const files = [
  'index.html','.nojekyll','LICENSE.txt','style.css','home.js','conductor.html',
  ...['overture','concert','cooperate','document','maestro','routine','team','voice'].map(n=>'assets/'+n+'.webp'),
  'assets/icon.svg','media/promo.mp4','media/tutorial.mp4','media/concert.mp4',
  'media/promo.vtt','media/tutorial.vtt','media/proposal.zip','media/morning.mid','media/morning.mp3'
];
let total = 0;
for(const file of files) {
  const source = path.join(src,file);
  const info = await lstat(source);
  assert(info.isFile() && (info.size || file === '.nojekyll'), 'Missing or empty file: '+file);
  assert(info.size < 100*1024*1024, file+' exceeds GitHub’s file limit');
  total += info.size;
  const target = path.join(out,file);
  await mkdir(path.dirname(target),{recursive:true});
  if(file!=='index.html') {
    await copyFile(source,target);
    continue;
  }
  let html = await readFile(source,'utf8');
  if(repo) {
    assert(/^[\w.-]+\/[\w.-]+$/.test(repo),'Invalid repository path');
    html = html.replace('name="repository" content=""','name="repository" content="https://github.com/'+repo+'"');
  }
  if(base) {
    const url = new URL(base.replace(/\/?$/,'/'));
    assert(url.protocol==='https:' && !url.search && !url.hash);
    html=html.replace('content="./assets/maestro.webp"','content="'+new URL('assets/maestro.webp',url).href+'"')
      .replace('</head>','  <link rel="canonical" href="'+url.href+'">\n</head>');
  }
  for (const match of html.matchAll(/(?:href|src|content)="\.\/([^"#]+)(?:#[^"]+)?"/g))
    assert(files.includes(match[1]),'Unexpected reference '+match[1]);
  await writeFile(target,html);
}
assert(total < 1e9);
console.log('C0dex Pages · '+files.length+' files · '+(total/1048576).toFixed(2)+' MiB · '+out);

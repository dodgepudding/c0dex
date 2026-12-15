import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const target = process.argv[2];
const { platform, arch } = process;
const mac = platform === 'darwin';
assert(['mac-arm64', 'mac-x64', 'windows-x64'].includes(target), 'Expected mac-arm64, mac-x64 or windows-x64');
assert.equal(target, `${mac ? 'mac' : platform === 'win32' ? 'windows' : platform}-${arch}`, 'Build on the target platform');
const { version, build, dependencies } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const out = build.directories.output;
const ext = mac ? '.dmg' : '.exe';
const files = fs.readdirSync(out, { withFileTypes: true })
  .filter(file => file.isFile() && file.name.endsWith(ext) && file.name.includes(version));
assert.equal(files.length, 1, `Expected one ${version} ${ext} installer in ${out}`);
const installer = path.join(out, files[0].name);
const app = mac
  ? path.join(out, arch === 'arm64' ? 'mac-arm64' : 'mac', 'C0dex.app', 'Contents')
  : path.join(out, 'win-unpacked');
const resources = path.join(app, mac ? 'Resources' : 'resources');

function checkBinary(file) {
  if (mac) {
    // A universal Mach-O is valid if it contains the requested slice.
    const slices = execFileSync('lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/);
    assert(slices.includes(arch === 'arm64' ? 'arm64' : 'x86_64'), `${file} contains ${slices.join(', ')}`);
  } else {
    // Check the actual installed executable, not the 32-bit NSIS bootstrapper.
    const fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(64);
    try {
      assert.equal(fs.readSync(fd, header, 0, 64, 0), 64, file);
      assert.equal(header.readUInt16LE(0), 0x5a4d, file); // MZ
      assert.equal(fs.readSync(fd, header, 0, 26, header.readUInt32LE(60)), 26, file);
      assert.equal(header.readUInt32LE(0), 0x4550, file); // PE
      assert.equal(header.readUInt16LE(4), 0x8664, file); // AMD64
      assert.equal(header.readUInt16LE(24), 0x20b, file); // PE32+
    } finally {
      fs.closeSync(fd);
    }
  }
  console.log(`Verified ${arch}: ${file}`);
}

const triple = mac ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : 'x86_64-pc-windows-msvc';
checkBinary(path.join(app, mac ? 'MacOS/C0dex' : 'C0dex.exe'));
checkBinary(path.join(resources, 'codex/vendor', triple, 'bin', mac ? 'codex' : 'codex.exe'));
checkBinary(path.join(resources, 'koffi', `${platform}_${arch}`, 'koffi.node'));
if (mac) checkBinary(path.join(resources, 'control/native/libc0dex-control.dylib'));
const canvas = mac ? `darwin-${arch}` : 'win32-x64-msvc';
checkBinary(path.join(resources, 'node_modules/@napi-rs', `canvas-${canvas}`, `skia.${canvas}.node`));

for (const [dest, source] of [
  ['C0dex-LICENSE.txt', 'LICENSE'],
  ['codex/LICENSE', 'assets/third-party/codex/LICENSE'],
  ['codex/UPSTREAM-NOTICE', 'assets/third-party/codex/NOTICE'],
  ['koffi/LICENSE.txt', 'node_modules/koffi/LICENSE.txt'],
]) {
  const contents = fs.readFileSync(path.join(resources, dest));
  assert(contents.length && contents.equals(fs.readFileSync(source)), `Invalid bundled license or notice: ${dest}`);
}
const notice = fs.readFileSync(path.join(resources, 'codex/NOTICE.txt'), 'utf8');
assert(notice.includes(`Version: ${dependencies['@openai/codex']}`), 'Wrong Codex notice');
if (mac) {
  execFileSync('hdiutil', ['verify', installer], { stdio: 'inherit' });
} else {
  const report = execFileSync('7z', ['t', '-tNSIS', '-bb1', installer], { encoding: 'utf8' });
  assert(report.includes('app-64.7z'), 'Missing x64 payload in NSIS installer');
}

const dir = path.join(out, 'verified');
const name = `C0dex-${version}-${target}${ext}`;
fs.mkdirSync(dir, { recursive: true });
assert(fs.readdirSync(dir).every(f => f === name || f === name + '.sha256'), 'Unexpected files in release/verified');
const dest = path.join(dir, name);
fs.copyFileSync(installer, dest);
const hash = createHash('sha256');
for await (const chunk of fs.createReadStream(dest)) hash.update(chunk);
const checksum = `${hash.digest('hex')}  ${name}\n`;
fs.writeFileSync(dest + '.sha256', checksum);
process.stdout.write(checksum);

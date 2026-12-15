import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepareKoffiRuntime, prepareCanvasRuntime } from './native-runtime.mjs';

const platform = process.platform;
const arch = process.arch;
prepareKoffiRuntime();
prepareCanvasRuntime();
fs.rmSync('build/control', { recursive: true, force: true });
fs.cpSync('assets/control', 'build/control', { recursive: true });
fs.mkdirSync('build/control/licenses', { recursive: true });
fs.copyFileSync('node_modules/@modelcontextprotocol/sdk/LICENSE','build/control/licenses/mcp-sdk-LICENSE');
fs.copyFileSync('node_modules/ws/LICENSE','build/control/licenses/ws-LICENSE');
fs.copyFileSync('node_modules/koffi/LICENSE.txt','build/control/licenses/koffi-LICENSE');
fs.copyFileSync('node_modules/officeparser/LICENSE','build/control/licenses/officeparser-LICENSE');
if (platform === 'darwin') {
  execFileSync('xcrun', ['swiftc', '-O', '-emit-library', '-module-name', 'C0dexControl', 'assets/control/native/mac.swift', '-o', 'build/control/native/libc0dex-control.dylib']);
}
const triple = platform === 'darwin' ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : platform === 'win32' ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc` : `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
const installed = path.resolve(`node_modules/@openai/codex-${platform}-${arch}/vendor/${triple}`);
if (!fs.existsSync(installed)) throw new Error(`Missing pinned Codex runtime: ${installed}`);
fs.rmSync('build/codex', { recursive: true, force: true });
fs.mkdirSync('build/codex/vendor', { recursive: true });
fs.cpSync(installed, `build/codex/vendor/${triple}`, { recursive: true });
fs.writeFileSync('build/codex/NOTICE.txt', 'C0dex bundles the open-source Codex CLI from https://github.com/openai/codex (Apache-2.0).\nVersion: 0.159.2\n');
fs.copyFileSync('assets/third-party/codex/LICENSE', 'build/codex/LICENSE');
fs.copyFileSync('assets/third-party/codex/NOTICE', 'build/codex/UPSTREAM-NOTICE');

for (const [entry, outfile] of [
  ['src/main/index.ts', 'dist-electron/main/index.js'],
  ['src/preload/index.ts', 'dist-electron/preload/index.cjs'],
]) {
  await build({
    entryPoints: [entry], outfile, bundle: true, platform: 'node', target: 'node22',
    format: outfile.endsWith('.cjs') ? 'cjs' : 'esm',
    external: ['electron','koffi'], sourcemap: true,
    ...(outfile.endsWith('.js') ? { banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } } : {}),
  });
}

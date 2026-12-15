import fs from 'node:fs';
import path from 'node:path';

// Koffi's native package is optional and can be omitted by dependency collectors.
// Its documented runtime loader also checks resources/koffi/<platform>_<arch>.
export function prepareKoffiRuntime({ modulesDirectory = path.resolve('node_modules'), outputDirectory = path.resolve('build/koffi'), platform = process.platform, arch = process.arch } = {}) {
  const triplet = `${platform}_${arch}`;
  const source = path.join(modulesDirectory, '@koromix', `koffi-${platform}-${arch}`, triplet, 'koffi.node');
  if (!fs.existsSync(source)) throw new Error(`Missing native Koffi runtime for ${platform}-${arch}: ${source}`);
  fs.rmSync(outputDirectory, { recursive: true, force: true });
  fs.mkdirSync(path.join(outputDirectory, triplet), { recursive: true });
  fs.copyFileSync(source, path.join(outputDirectory, triplet, 'koffi.node'));
  fs.copyFileSync(path.join(modulesDirectory, 'koffi', 'LICENSE.txt'), path.join(outputDirectory, 'LICENSE.txt'));
}

// PDF/image code loads Canvas dynamically through createRequire. Bundle both its
// JS loader and the matching native package outside ASAR so dependency collectors
// cannot omit these optional modules, including during cross-platform packaging.
export function prepareCanvasRuntime({ modulesDirectory = path.resolve('node_modules'), outputDirectory = path.resolve('build/native-node-modules'), platform = process.platform, arch = process.arch } = {}) {
  let nativeName;
  if (platform === 'darwin') nativeName = `canvas-darwin-${arch}`;
  else if (platform === 'win32') nativeName = `canvas-win32-${arch}-msvc`;
  else if (platform === 'linux') {
    const glibc = process.platform !== 'linux' || !!process.report?.getReport()?.header?.glibcVersionRuntime;
    nativeName = arch === 'arm' ? 'canvas-linux-arm-gnueabihf' : `canvas-linux-${arch}-${glibc ? 'gnu' : 'musl'}`;
  } else if (platform === 'android') nativeName = `canvas-android-${arch}`;
  else throw new Error(`Unsupported Canvas runtime platform: ${platform}-${arch}`);
  const packages = ['canvas', nativeName];
  for (const name of packages) {
    const source = path.join(modulesDirectory, '@napi-rs', name);
    if (!fs.existsSync(path.join(source, 'package.json')) || (name !== 'canvas' && !fs.readdirSync(source).some(file => file.endsWith('.node')))) {
      throw new Error(`Missing Canvas runtime for ${platform}-${arch}: ${source}`);
    }
  }
  for (const name of packages) {
    const target = path.join(outputDirectory, '@napi-rs', name);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(modulesDirectory, '@napi-rs', name), target, { recursive: true });
  }
}

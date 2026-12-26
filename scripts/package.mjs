#!/usr/bin/env node
// Builds the installer for people without a terminal: node scripts/package.mjs <linux|macos|windows> [x64|arm64]
// It holds Node and a complete copy of the package, so installing needs nothing else and no network.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_VERSION = 'v24.24.0';
const [system, arch = process.arch] = process.argv.slice(2);
if (!['linux', 'macos', 'windows'].includes(system) || !['x64', 'arm64'].includes(arch)) {
  throw new Error('usage: node scripts/package.mjs <linux|macos|windows> [x64|arm64]');
}

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'));
const out = resolve(process.env.HAILIT_PACKAGE_DIR ?? join(repository, 'release-artifacts'));
const work = join(out, `.work-${system}-${arch}`);
const from = (...path) => join(repository, 'packaging', ...path);
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
const fill = (file) => readFileSync(file, 'utf8').replaceAll('@VERSION@', version).replaceAll('@NODE@', NODE_VERSION);
const write = (file, text, mode = 0o644) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); chmodSync(file, mode); };

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

/** Node as its makers publish it, checked against their list of sums. */
async function placeNode(target) {
  const platform = { linux: 'linux', macos: 'darwin', windows: 'win' }[system];
  const file = `node-${NODE_VERSION}-${platform}-${arch}.${system === 'windows' ? 'zip' : 'tar.gz'}`;
  const cache = join(out, '.node');
  const archive = join(cache, file);
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  const get = async (name) => {
    const response = await fetch(`${base}/${name}`);
    if (!response.ok) throw new Error(`${name}: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const sums = (await get('SHASUMS256.txt')).toString();
  const expected = sums.split('\n').find((line) => line.endsWith(`  ${file}`))?.split(' ')[0];
  mkdirSync(cache, { recursive: true });
  if (!existsSync(archive)) writeFileSync(archive, await get(file));
  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (actual !== expected) { rmSync(archive); throw new Error(`${file} is not what nodejs.org published`); }
  const unpacked = join(work, 'node');
  mkdirSync(unpacked);
  if (file.endsWith('.zip')) run('unzip', ['-q', archive, '-d', unpacked]);
  else run('tar', ['-xzf', archive, '-C', unpacked]);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(join(unpacked, readdirSync(unpacked)[0]), target);
  // npm stays: updates and the connectors of agents need it.
  for (const extra of ['include', 'share', 'CHANGELOG.md', 'README.md', 'lib/node_modules/corepack', 'node_modules/corepack', 'bin/corepack', 'corepack', 'corepack.cmd']) {
    rmSync(join(target, extra), { recursive: true, force: true });
  }
}

/** The package with everything it needs for that system, in the versions of the lockfile that the tests ran with. */
function placeApp(target) {
  const dependencies = join(work, 'dependencies');
  mkdirSync(dependencies);
  for (const file of ['package.json', 'pnpm-lock.yaml', '.npmrc']) cpSync(join(repository, file), join(dependencies, file));
  const os = { linux: 'linux', macos: 'darwin', windows: 'win32' }[system];
  run('npx', ['-y', JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')).packageManager, 'install', '--frozen-lockfile', '--prod', '--ignore-scripts',
    '--node-linker=hoisted', '--package-import-method=copy', `--os=${os}`, `--cpu=${arch}`, '--libc=glibc'], { cwd: dependencies });
  mkdirSync(target, { recursive: true });
  renameSync(join(dependencies, 'node_modules'), join(target, 'node_modules'));
  for (const own of ['.modules.yaml', '.pnpm-workspace-state-v1.json', '.pnpm', '.bin']) rmSync(join(target, 'node_modules', own), { recursive: true, force: true });
  run('npm', ['pack', '--ignore-scripts', '--pack-destination', work], { cwd: repository, stdio: ['ignore', 'ignore', 'inherit'] });
  const app = join(target, 'node_modules/hailit');
  mkdirSync(app);
  run('tar', ['-xzf', join(work, `hailit-${version}.tgz`), '-C', app, '--strip-components=1']);
  write(join(target, 'package.json'), '{"private":true}\n');
  write(join(target, 'bundle.json'), `${JSON.stringify({ version })}\n`);
}

async function linux() {
  const root = join(work, 'root');
  await placeNode(join(root, 'opt/hailit/node'));
  placeApp(join(root, 'opt/hailit/app'));
  write(join(root, 'opt/hailit/hailit'), fill(from('linux', 'hailit')), 0o755);
  mkdirSync(join(root, 'usr/bin'), { recursive: true });
  run('ln', ['-s', '/opt/hailit/hailit', join(root, 'usr/bin/hailit')]);
  write(join(root, 'usr/share/applications/hailit.desktop'), fill(from('linux', 'hailit.desktop')));
  mkdirSync(join(root, 'usr/share/icons/hicolor/scalable/apps'), { recursive: true });
  cpSync(join(repository, 'assets/brand/hailit-rounded.svg'), join(root, 'usr/share/icons/hicolor/scalable/apps/hailit.svg'));
  const license = readFileSync(join(repository, 'LICENSE'), 'utf8').trim();
  write(join(root, 'usr/share/doc/hailit/copyright'), fill(from('linux', 'copyright')).replace('@LICENSE@', license));
  const debArch = arch === 'x64' ? 'amd64' : 'arm64';
  write(join(root, 'DEBIAN/control'), fill(from('linux', 'control')).replaceAll('@ARCH@', debArch));
  write(join(root, 'DEBIAN/prerm'), fill(from('linux', 'prerm')), 0o755);
  const file = join(out, `HailIt-${version}-${debArch}.deb`);
  run('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', root, file]);
  return file;
}

async function macos() {
  const app = join(work, 'root/HailIt.app');
  await placeNode(join(app, 'Contents/Resources/node'));
  placeApp(join(app, 'Contents/Resources/app'));
  write(join(app, 'Contents/MacOS/HailIt'), fill(from('macos', 'HailIt')), 0o755);
  write(join(app, 'Contents/Info.plist'), fill(from('macos', 'Info.plist')));
  if (process.platform !== 'darwin') {
    process.stdout.write(`pkgbuild exists only on macOS; the app is at ${app}\n`);
    return undefined;
  }
  const icons = join(work, 'HailIt.iconset');
  mkdirSync(icons);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      run('sips', ['-z', pixels, pixels, join(repository, 'assets/hailit.png'), '--out', join(icons, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
    }
  }
  run('iconutil', ['-c', 'icns', icons, '-o', join(app, 'Contents/Resources/HailIt.icns')]);
  // Without these identities the package works on this Mac; elsewhere the system refuses to open it.
  const { HAILIT_APP_IDENTITY: appIdentity, HAILIT_INSTALLER_IDENTITY: installerIdentity, HAILIT_NOTARY_PROFILE: notary } = process.env;
  if (appIdentity) {
    run('codesign', ['--force', '--timestamp', '--options', 'runtime', '--entitlements', from('macos', 'node.entitlements'), '--sign', appIdentity, join(app, 'Contents/Resources/node/bin/node')]);
    run('codesign', ['--force', '--timestamp', '--options', 'runtime', '--sign', appIdentity, app]);
  }
  const file = join(out, `HailIt-${version}-${arch}.pkg`);
  run('pkgbuild', [
    '--root', join(work, 'root'), '--component-plist', from('macos', 'component.plist'), '--install-location', '/Applications',
    '--identifier', 'io.hailit.app', '--version', version, ...(installerIdentity ? ['--sign', installerIdentity] : []), file,
  ]);
  if (notary) {
    run('xcrun', ['notarytool', 'submit', file, '--keychain-profile', notary, '--wait']);
    run('xcrun', ['stapler', 'staple', file]);
  }
  return file;
}

async function windows() {
  const root = join(work, 'root');
  await placeNode(join(root, `node-${NODE_VERSION}`));
  placeApp(join(root, 'app'));
  cpSync(join(repository, 'assets/hailit.ico'), join(root, 'hailit.ico'));
  const file = join(out, `HailIt-${version}-${arch}.exe`);
  const make = (script, target) => run('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', `-DVERSION=${version}`, `-DNODE=${NODE_VERSION}`, `-DROOT=${root}`, `-DOUT=${target}`, from('windows', script)]);
  make('launcher.nsi', join(root, 'HailIt.exe'));
  make('installer.nsi', file);
  return file;
}

const file = await { linux, macos, windows }[system]();
if (file) {
  rmSync(work, { recursive: true, force: true });
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  write(`${file}.sha256`, `${sum}  ${basename(file)}\n`);
  process.stdout.write(`${file}\n`);
}

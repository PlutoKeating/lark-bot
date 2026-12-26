import { existsSync } from 'node:fs';
import { cp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AppPaths } from '../config/app-paths.js';
import { bundledApp } from '../platform/bundle.js';
import { captureOutput } from '../platform/capture-output.js';
import { withFileLock } from '../platform/file-lock.js';
import { FIRST_VERSION, FORMER_PACKAGE_NAME, ownPackageInfo, PACKAGE_NAME, readManifest } from '../platform/own-package.js';
import { npmCommand, npmRoutes } from './npm.js';
import { compareVersions } from './versions.js';

/**
 * Background services run a copy of the package under the data directory, so
 * they neither depend on the npx cache, which npm may clear, nor need the
 * rights to install packages globally.
 */

/** Covers every attempt together; the handoff gives up on the worker after 35 minutes. */
const INSTALL_TIMEOUT_MS = 30 * 60_000;

/** Where the package is; one from before the rename as long as nothing newer took its place. */
function packageDir(prefix: string): string {
  const [own, former] = [PACKAGE_NAME, FORMER_PACKAGE_NAME].map((name) => join(prefix, 'node_modules', name)) as [string, string];
  return !existsSync(own) && existsSync(former) ? former : own;
}

/** The command a background service starts. */
export function appCli(paths: AppPaths): string {
  return join(packageDir(paths.appDir), 'dist', 'cli.js');
}

export function installedVersion(paths: AppPaths): string | undefined {
  return readManifest(join(packageDir(paths.appDir), 'package.json'))?.version;
}

/** What setup installs: this version, or what a developer points it to. */
export function ownPackageSpec(env: NodeJS.ProcessEnv = process.env): string {
  return env.LARK_BOT_SETUP_PACKAGE?.trim() || packageSpec(ownPackageInfo().version);
}

export function packageSpec(version: string): string {
  return `${compareVersions(version, FIRST_VERSION) < 0 ? FORMER_PACKAGE_NAME : PACKAGE_NAME}@${version}`;
}

export type InstallErrorCode =
  | 'filesystem-access'
  | 'registry-unavailable'
  | 'version-unavailable'
  | 'npm-unavailable'
  | 'failed';

/** `interrupted` left no result; with `upgrade-failed` the new version is there, but not everything after it went well. */
export type UpdateErrorCode = InstallErrorCode | 'interrupted' | 'upgrade-failed';

export class InstallError extends Error {
  constructor(readonly code: InstallErrorCode, message: string) {
    super(message);
  }
}

export interface InstallDeps {
  run?: typeof captureOutput;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** The complete copy an installer brought along. */
  bundle?: string;
}

/** Install beside the current copy and swap, so an attempt that fails or is cut off leaves the working one in place. */
export function installApp(paths: AppPaths, spec: string, deps: InstallDeps = {}): Promise<void> {
  // Every bot of this data directory runs the same copy.
  return withFileLock(`${paths.appDir}.lock`, '另一个 HailIt 正在安装，请等它完成', () => install(paths, spec, deps));
}

async function install(paths: AppPaths, spec: string, deps: InstallDeps): Promise<void> {
  const run = deps.run ?? captureOutput;
  const next = `${paths.appDir}.next`;
  const previous = `${paths.appDir}.previous`;
  const cache = `${paths.appDir}.npm-cache`;
  const { command, prefix } = npmCommand();
  const deadline = Date.now() + (deps.timeoutMs ?? INSTALL_TIMEOUT_MS);
  let failure: InstallError | undefined;
  // The computer went off in the middle of a swap.
  if (!existsSync(paths.appDir) && existsSync(previous)) await rename(previous, paths.appDir);
  const bundle = spec === packageSpec(ownPackageInfo().version) ? deps.bundle ?? bundledApp() : undefined;
  if (bundle !== undefined) {
    await rm(next, { recursive: true, force: true });
    await cp(bundle, next, { recursive: true, filter: (path) => basename(path) !== 'bundle.json' });
  }
  for (const { registryArgs, env } of bundle === undefined ? npmRoutes(deps.env) : []) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await rm(next, { recursive: true, force: true });
    await mkdir(next, { recursive: true });
    const result = await run(
      command,
      [...prefix, 'install', '--prefix', next, '--cache', cache, '--no-audit', '--no-fund', ...registryArgs, spec],
      remaining,
      { cwd: next, env, umask: 0o077 },
    );
    failure = result.code === 0 ? undefined : installFailure(result);
    if (failure === undefined || (failure.code !== 'registry-unavailable' && failure.code !== 'version-unavailable')) break;
  }
  if (failure) {
    await rm(next, { recursive: true, force: true });
    // Otherwise the cache stays, so the next attempt resumes the download.
    if (failure.code === 'filesystem-access') await rm(cache, { recursive: true, force: true });
    throw failure;
  }
  const started = await run(process.execPath, [join(packageDir(next), 'dist', 'cli.js'), '--version'], 30_000);
  if (started.code !== 0) {
    throw new InstallError('failed', `the new version does not start: ${started.stderr.trim().slice(-300)}`);
  }
  await leaveFormerEntry(next);
  await rm(previous, { recursive: true, force: true });
  await rename(paths.appDir, previous).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  try {
    await rename(next, paths.appDir);
  } catch (error) {
    await rename(previous, paths.appDir);
    throw error;
  }
  await rm(previous, { recursive: true, force: true });
  await rm(cache, { recursive: true, force: true });
}

/** A startup entry that was made under the former name may be one that the bot is not allowed to rewrite. */
export async function leaveFormerEntry(prefix: string): Promise<void> {
  const directory = join(prefix, 'node_modules', FORMER_PACKAGE_NAME);
  if (packageDir(prefix) === directory) return;
  const { version } = readManifest(join(packageDir(prefix), 'package.json')) ?? {};
  await rm(directory, { recursive: true, force: true });
  await mkdir(join(directory, 'dist'), { recursive: true });
  await writeFile(join(directory, 'package.json'), `${JSON.stringify({ name: FORMER_PACKAGE_NAME, version, type: 'module' })}\n`);
  await writeFile(join(directory, 'dist', 'cli.js'), `import { main } from '../../${PACKAGE_NAME}/dist/cli.js';\nawait main();\n`);
}

function installFailure({ code, stdout, stderr }: { code: number; stdout: string; stderr: string }): InstallError {
  // A warning is about something npm already got past.
  const output = `${stderr}\n${stdout}`.split('\n').filter((line) => !/\bWARN\b/iu.test(line)).join('\n').trim();
  const reason = output.slice(-300) || `npm exited with code ${String(code)}`;
  if (/\b(?:EACCES|EPERM)\b|permission denied|access is denied/iu.test(output)) return new InstallError('filesystem-access', reason);
  if (/\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|E50\d|ENETUNREACH|EHOSTUNREACH|EIDLETIMEOUT|ERR_SOCKET_TIMEOUT|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_\w+)\b|socket hang up|network aborted/iu.test(output)) {
    return new InstallError('registry-unavailable', reason);
  }
  if (/\b(?:ETARGET|E404)\b/u.test(output)) return new InstallError('version-unavailable', reason);
  if (/^spawn .*ENOENT/u.test(output)) return new InstallError('npm-unavailable', reason);
  return new InstallError('failed', reason);
}

export function updateFailureHint(code: UpdateErrorCode): { zh: string; en: string } {
  switch (code) {
    case 'filesystem-access':
      return { zh: '数据目录没有写权限，请检查后重新发送 `/upgrade`。', en: 'The data directory is not writable. Check its permissions, then send `/upgrade` again.' };
    case 'registry-unavailable':
      return { zh: '下载太慢或网络中断；已下载的部分会保留，请稍后重新发送 `/upgrade`。', en: 'The download was too slow or interrupted. What is already downloaded is kept; send `/upgrade` again later.' };
    case 'version-unavailable':
      return { zh: 'npm 源上还没有这个版本；请过几分钟重新发送 `/upgrade`。', en: 'The npm registry does not have this version yet. Send `/upgrade` again in a few minutes.' };
    case 'npm-unavailable':
      return { zh: '无法启动 npm；请检查电脑上的 Node.js 与 npm。', en: 'npm could not start. Check Node.js and npm on the computer.' };
    case 'interrupted':
      return { zh: '更新中途被打断，可能是机器人或电脑重启了；已下载的部分会保留，请重新发送 `/upgrade`。', en: 'The update was cut off, perhaps by a restart of the bot or the computer. What is already downloaded is kept; send `/upgrade` again.' };
    case 'upgrade-failed':
      return { zh: '新版本已装好，但守护进程或重启没有完成；请发送 `/doctor` 检查。', en: 'The new version is installed, but the guardian or the restart did not finish. Send `/doctor` to check.' };
    case 'failed':
      return { zh: '新版本没有装好，仍在运行原来的版本。', en: 'The new version could not be installed; the current one keeps running.' };
  }
}

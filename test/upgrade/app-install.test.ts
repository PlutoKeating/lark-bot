import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAppPaths, type AppPaths } from '../../src/config/app-paths.js';
import { appCli, installApp, installedVersion, ownPackageSpec } from '../../src/upgrade/app-install.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function home(): Promise<AppPaths> {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-app-'));
  roots.push(root);
  return resolveAppPaths(root);
}

async function writePackage(prefix: string, version: string): Promise<void> {
  const dir = join(prefix, 'node_modules', 'lark-bot');
  await mkdir(join(dir, 'dist'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'lark-bot', version }));
  await writeFile(join(dir, 'dist', 'cli.js'), '');
}

/** An npm that installs `version`, after failing with each of `failures`. */
function fakeNpm(version: string, failures: string[] = []) {
  return vi.fn(async (_command: string, args: readonly string[]) => {
    if (!args.includes('install')) return { code: 0, stdout: version, stderr: '' };
    const failure = failures.shift();
    if (failure) return { code: 1, stdout: '', stderr: failure };
    await writePackage(args[args.indexOf('--prefix') + 1]!, version);
    return { code: 0, stdout: '', stderr: '' };
  });
}

describe('installApp', () => {
  it('puts the package where the service runs it and replaces an older one', async () => {
    const paths = await home();
    await installApp(paths, 'lark-bot@0.1.0', { run: fakeNpm('0.1.0'), env: {} });
    expect(installedVersion(paths)).toBe('0.1.0');
    await access(appCli(paths));
    await installApp(paths, 'lark-bot@0.2.0', { run: fakeNpm('0.2.0'), env: {} });
    expect(installedVersion(paths)).toBe('0.2.0');
    for (const leftover of ['.next', '.previous', '.npm-cache']) await expect(access(`${paths.appDir}${leftover}`)).rejects.toThrow();
  });

  it('tries the official registry when the configured one fails', async () => {
    const paths = await home();
    const run = fakeNpm('0.2.0', ['npm error code E503']);
    await installApp(paths, 'lark-bot@0.2.0', { run, env: {} });
    expect(run.mock.calls[1]?.[1]).toContain('https://registry.npmjs.org');
    expect(installedVersion(paths)).toBe('0.2.0');
  });

  it.each([
    ['npm error code EACCES', 'filesystem-access'],
    ['npm error code ETARGET', 'version-unavailable'],
    ['spawn npm ENOENT', 'npm-unavailable'],
    ['npm warn deprecated ETIMEDOUT\nnpm error something else', 'failed'],
  ])('keeps the working version after %j', async (stderr, code) => {
    const paths = await home();
    await writePackage(paths.appDir, '0.1.0');
    await expect(installApp(paths, 'lark-bot@0.2.0', { run: fakeNpm('0.2.0', [stderr, stderr, stderr]), env: {} }))
      .rejects.toMatchObject({ code });
    expect(installedVersion(paths)).toBe('0.1.0');
  });

  it('keeps what is downloaded for the next attempt, but not a cache it may not write', async () => {
    for (const [stderr, kept] of [['npm error code E503', true], ['npm error code EACCES', false]] as const) {
      const paths = await home();
      const run = vi.fn(async (_command: string, args: readonly string[]) => {
        await mkdir(args[args.indexOf('--cache') + 1]!, { recursive: true });
        return { code: 1, stdout: '', stderr };
      });
      await expect(installApp(paths, 'lark-bot@0.2.0', { run, env: {} })).rejects.toThrow();
      const cache = access(`${paths.appDir}.npm-cache`);
      await (kept ? expect(cache).resolves.toBeUndefined() : expect(cache).rejects.toThrow());
    }
  });

  it('shares its time among all attempts', async () => {
    const paths = await home();
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { code: 1, stdout: '', stderr: 'npm error code ETIMEDOUT' };
    });
    await expect(installApp(paths, 'lark-bot@0.2.0', { run, env: {}, timeoutMs: 20 })).rejects.toMatchObject({ code: 'registry-unavailable' });
    expect(run).toHaveBeenCalledOnce();
  });

  it('gives the package to its owner alone', async () => {
    const paths = await home();
    const run = fakeNpm('0.1.0');
    await installApp(paths, 'lark-bot@0.1.0', { run, env: {} });
    expect(run.mock.calls[0]).toContainEqual(expect.objectContaining({ umask: 0o077 }));
  });

  it('keeps the working version when the new one does not start', async () => {
    const paths = await home();
    await writePackage(paths.appDir, '0.1.0');
    const npm = fakeNpm('0.2.0');
    const run = vi.fn(async (command: string, args: readonly string[]) =>
      args.includes('--version') ? { code: 1, stdout: '', stderr: 'SyntaxError' } : npm(command, args));
    await expect(installApp(paths, 'lark-bot@0.2.0', { run, env: {} })).rejects.toThrow('SyntaxError');
    expect(installedVersion(paths)).toBe('0.1.0');
  });

  it('lets one bot install at a time', async () => {
    const paths = await home();
    let finish: () => void = () => {};
    const slow = vi.fn(async (command: string, args: readonly string[]) => {
      if (args.includes('install')) await new Promise<void>((resolve) => { finish = resolve; });
      return fakeNpm('0.2.0')(command, args);
    });
    const first = installApp(paths, 'lark-bot@0.2.0', { run: slow, env: {} });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    const other = fakeNpm('0.3.0');
    await expect(installApp(paths, 'lark-bot@0.3.0', { run: other, env: {} })).rejects.toThrow('正在安装');
    expect(other).not.toHaveBeenCalled();
    finish();
    await first;
    expect(installedVersion(paths)).toBe('0.2.0');
  });

  it('runs npm on a cache of its own, outside the user’s project', async () => {
    const paths = await home();
    const run = fakeNpm('0.1.0');
    await installApp(paths, 'lark-bot@0.1.0', { run, env: {} });
    expect(run.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['--cache', `${paths.appDir}.npm-cache`]));
    expect(dirname(paths.appDir)).toBe(paths.root);
  });
});

describe('ownPackageSpec', () => {
  it('pins the running version unless a developer points elsewhere', () => {
    expect(ownPackageSpec({})).toMatch(/^lark-bot@\d+\.\d+\.\d+/u);
    expect(ownPackageSpec({ LARK_BOT_SETUP_PACKAGE: '/tmp/lark-bot.tgz' })).toBe('/tmp/lark-bot.tgz');
  });
});

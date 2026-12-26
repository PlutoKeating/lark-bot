import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAppPaths, type AppPaths } from '../../src/config/app-paths.js';
import { beforeLogin, buildLaunchDaemon, holdUntilLogin } from '../../src/service/before-login.js';
import type { CommandRunner } from '../../src/service/types.js';

let root: string;
let paths: AppPaths;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'before-login-'));
  paths = resolveAppPaths(root);
  await mkdir(paths.serviceDir);
  for (const profile of ['default', 'work']) await writeFile(paths.serviceMetadataFile(profile), '{}');
  await writeFile(paths.serviceIntentFile('work'), '{"desiredState":"stopped"}');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const runner = (): ReturnType<typeof vi.fn<CommandRunner>> => vi.fn<CommandRunner>(async () => ({ code: 0, stdout: 'yes\n', stderr: '' }));

describe('beforeLogin', () => {
  it('needs nothing but the user on Linux', async () => {
    let on = false;
    const run = vi.fn<CommandRunner>(async (_command, [action]) => {
      if (action !== 'show-user') on = action === 'enable-linger';
      return { code: 0, stdout: on ? 'yes\n' : 'no\n', stderr: '' };
    });
    const early = beforeLogin(paths, 'linux', run);
    expect(await early.enabled()).toBe(false);
    await early.enable();
    expect(await early.enabled()).toBe(true);
    expect(run.mock.calls[0]).toEqual(['loginctl', ['show-user', userInfo().username, '--property=Linger', '--value']]);
  });

  it('asks an administrator on macOS and runs as the user', async () => {
    const run = runner();
    await beforeLogin(paths, 'darwin', run).enable();
    expect(run.mock.calls[0]![0]).toBe('osascript');
    expect(run.mock.calls[0]![1][1]).toMatch(/^do shell script ".*LaunchDaemons\/io\.lark-bot\.before-login\.plist'" with administrator privileges$/u);
    const plist = buildLaunchDaemon(paths, 'me', '/Users/me', '/opt/node/bin/node');
    expect(plist).toContain('<key>UserName</key>\n  <string>me</string>');
    expect(plist).toContain('<string>before-login</string>\n    <string>run</string>');
  });

  it('changes the tasks of every installed bot on Windows', async () => {
    const run = runner();
    await beforeLogin(paths, 'win32', run).enable();
    const decode = (text: string): string => Buffer.from(text, 'base64').toString('utf16le');
    const outer = decode(run.mock.calls[0]![1].at(-1)!);
    expect(outer).toContain('-Verb RunAs');
    const inner = decode(/'([A-Za-z0-9+/=]{100,})'/u.exec(outer)![1]!);
    expect(inner).toContain("@('lark-bot-default', 'lark-bot-work')");
    expect(inner).toContain('-LogonType S4U');
    expect(inner).toContain('-AtStartup');
  });

  it('runs what should run until the user signs in, and hands over then', async () => {
    let signedIn = false;
    const started: string[] = [];
    let child: ChildProcess | undefined;
    const over = holdUntilLogin(paths, {
      signedIn: () => signedIn, pollMs: 20,
      start: (profile) => { started.push(profile); return child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); },
    });
    await vi.waitFor(() => expect(started).toEqual(['default']));
    signedIn = true;
    await over;
    expect(child!.signalCode).toBe('SIGTERM');
  });
});

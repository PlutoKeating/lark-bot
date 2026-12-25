import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  findGuardianProcess,
  isProcessAlive,
  matchGuardianProcess,
  matchProfileProcess,
  spawnDetached,
} from '../../src/guardian/process.js';
import { captureOutput } from '../../src/platform/capture-output.js';

describe('guardian process watch', () => {
  it('resolves and verifies the Linux systemd resident PID', async () => {
    const run = vi.fn(async (command: string) => {
      if (command === 'systemctl') return { code: 0, stdout: '4242\n', stderr: '' };
      return {
        code: 0,
        stdout: ' 4242 1 node /home/u/node_modules/lark-bot/dist/cli.js guardian run\n',
        stderr: '',
      };
    });

    await expect(findGuardianProcess({
      platform: 'linux',
      currentPid: 9000,
      run,
      isAlive: () => true,
    })).resolves.toEqual(expect.objectContaining({ pid: 4242 }));
    expect(run).toHaveBeenCalledWith(
      'systemctl',
      ['--user', 'show', 'lark-bot.guardian.service', '--property=MainPID', '--value'],
      10_000,
    );
  });

  it('resolves and verifies the macOS launchd resident PID', async () => {
    const run = vi.fn(async (command: string) => {
      if (command === 'launchctl') {
        return { code: 0, stdout: 'io.lark-bot-guardian = {\n  pid = 5151\n}\n', stderr: '' };
      }
      return {
        code: 0,
        stdout: ' 5151 1 /opt/homebrew/bin/node /Users/u/lark-bot/dist/cli.js guardian run\n',
        stderr: '',
      };
    });

    await expect(findGuardianProcess({
      platform: 'darwin',
      currentPid: 9000,
      uid: 501,
      run,
      isAlive: () => true,
    })).resolves.toEqual(expect.objectContaining({ pid: 5151 }));
    expect(run).toHaveBeenCalledWith(
      'launchctl',
      ['print', 'gui/501/io.lark-bot-guardian'],
      10_000,
    );
  });

  it('resolves the unique Windows Startup guardian from CIM JSON', async () => {
    const cmdline = '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\node_modules\\lark-bot\\dist\\cli.js" guardian run';
    const run = vi.fn(async () => ({
      code: 0,
      stdout: JSON.stringify([
        { ProcessId: 6262, ParentProcessId: 1, CommandLine: cmdline },
        { ProcessId: 7000, ParentProcessId: 1, CommandLine: null },
      ]),
      stderr: '',
    }));

    await expect(findGuardianProcess({
      platform: 'win32',
      currentPid: 9000,
      run,
      isAlive: () => true,
    })).resolves.toEqual({ pid: 6262, ppid: 1, cmdline });
    expect(run).toHaveBeenCalledWith(
      'powershell.exe',
      expect.arrayContaining(['Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress']),
      10_000,
    );
  });

  it('takes the real node, not the version-manager shim that started it', async () => {
    const args = '"C:\\Users\\u\\lark-bot\\dist\\cli.js" guardian run';
    const run = vi.fn(async () => ({
      code: 0,
      stdout: JSON.stringify([
        { ProcessId: 6262, ParentProcessId: 1, CommandLine: `node ${args}` },
        { ProcessId: 6263, ParentProcessId: 6262, CommandLine: `"C:\\node\\24\\node.exe" ${args}` },
      ]),
      stderr: '',
    }));

    await expect(findGuardianProcess({ platform: 'win32', currentPid: 9000, run, isAlive: () => true }))
      .resolves.toEqual(expect.objectContaining({ pid: 6263 }));
  });

  it('accepts the shim as the service manager PID of the real node', async () => {
    const run = vi.fn(async (command: string) => command === 'systemctl'
      ? { code: 0, stdout: '7001\n', stderr: '' }
      : {
          code: 0,
          stdout: [
            ' 7001 1 node /a/lark-bot/dist/cli.js guardian run',
            ' 7002 7001 /opt/node/bin/node /a/lark-bot/dist/cli.js guardian run',
          ].join('\n'),
          stderr: '',
        });

    await expect(findGuardianProcess({ platform: 'linux', currentPid: 9000, run, isAlive: () => true }))
      .resolves.toEqual(expect.objectContaining({ pid: 7002 }));
  });

  it('fails closed when multiple resident guardian commands are alive', async () => {
    const run = vi.fn(async (command: string) => command === 'systemctl'
      ? { code: 0, stdout: '7001\n', stderr: '' }
      : {
          code: 0,
          stdout: [
            ' 7001 1 node /a/lark-bot/dist/cli.js guardian run',
            ' 7002 1 node /b/lark-bot/dist/cli.js guardian run',
          ].join('\n'),
          stderr: '',
        });

    await expect(findGuardianProcess({
      platform: 'linux',
      currentPid: 9000,
      run,
      isAlive: () => true,
    })).resolves.toBeUndefined();
  });

  it('fails closed when the service manager PID disagrees with the process scan', async () => {
    const run = vi.fn(async (command: string) => command === 'systemctl'
      ? { code: 0, stdout: '7002\n', stderr: '' }
      : {
          code: 0,
          stdout: ' 7001 1 node /a/lark-bot/dist/cli.js guardian run\n',
          stderr: '',
        });

    await expect(findGuardianProcess({
      platform: 'linux',
      currentPid: 9000,
      run,
      isAlive: () => true,
    })).resolves.toBeUndefined();
  });

  it('fails closed when the verified candidate exits before it is returned', async () => {
    const run = vi.fn(async () => ({
      code: 0,
      stdout: ' 7001 1 node /a/lark-bot/dist/cli.js guardian run\n',
      stderr: '',
    }));
    const isAlive = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    await expect(findGuardianProcess({
      platform: 'freebsd',
      currentPid: 9000,
      run,
      isAlive,
    })).resolves.toBeUndefined();
    expect(isAlive).toHaveBeenCalledTimes(2);
  });

  it('never returns the querying process as the resident guardian', async () => {
    const run = vi.fn(async () => ({
      code: 0,
      stdout: ' 9000 1 node /a/lark-bot/dist/cli.js guardian run\n',
      stderr: '',
    }));

    await expect(findGuardianProcess({
      platform: 'freebsd',
      currentPid: 9000,
      run,
      isAlive: () => true,
    })).resolves.toBeUndefined();
  });

  it.each([
    'node /home/u/node_modules/lark-bot/dist/cli.js guardian run',
    '/opt/homebrew/bin/node /Users/u/lark-bot/dist/cli.js guardian run --profile work',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\node_modules\\lark-bot\\dist\\cli.js" guardian run',
  ])('matches the installed resident guardian command exactly: %s', (cmdline) => {
    expect(matchGuardianProcess(cmdline)).toBe(true);
  });

  it.each([
    'node /home/u/node_modules/lark-bot/dist/cli.js guardian status',
    'node /home/u/other/dist/cli.js guardian run',
    'node /home/u/node_modules/lark-bot/dist/cli.js guardian runner',
    'node -e "console.log(\\"guardian run\\")"',
  ])('rejects a non-resident guardian identity: %s', (cmdline) => {
    expect(matchGuardianProcess(cmdline)).toBe(false);
  });

  it('matches bot processes without colliding with other profiles', () => {
    const cli = 'node /home/u/.lark-bot/app/node_modules/lark-bot/dist/cli.js';
    expect(matchProfileProcess(`${cli} start --profile work`, 'work')).toBe(true);
    expect(matchProfileProcess(`${cli} start --profile=work --env-file /x/work.env`, 'work')).toBe(true);
    expect(matchProfileProcess(`${cli} start --profile work-2`, 'work')).toBe(false);
    expect(matchProfileProcess(`${cli} start --profile=other`, 'work')).toBe(false);
    expect(matchProfileProcess(`node /x/other/dist/cli.js start --profile work`, 'work')).toBe(false);
    expect(matchProfileProcess(`${cli} upgrade --profile work`, 'work')).toBe(false);
    expect(matchProfileProcess(`${cli} service-supervise --profile work`, 'work')).toBe(false);
  });

  it('takes a bot that was started without naming a profile for the default one', () => {
    const cli = 'node /home/u/node_modules/.bin/../lark-bot/dist/cli.js start';
    expect(matchProfileProcess(cli, 'default')).toBe(true);
    expect(matchProfileProcess(cli, 'work')).toBe(false);
  });

  it('captures command output', async () => {
    const result = await captureOutput('node', ['-e', 'console.log("ok")'], 5_000);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('ok');
  });

  it('applies an explicit umask to child-created private directories', async () => {
    if (process.platform === 'win32') return;
    const root = await mkdtemp(join(tmpdir(), 'guardian-capture-umask-'));
    try {
      const previousUmask = process.umask(0o117);
      let pending: ReturnType<typeof captureOutput>;
      try {
        pending = captureOutput(
          process.execPath,
          ['-e', 'require("node:fs").mkdirSync("private-child", { mode: 0o777 })'],
          5_000,
          { cwd: root, umask: 0o077 },
        );
      } finally {
        process.umask(previousUmask);
      }
      const result = await pending;
      expect(result.code).toBe(0);
      expect((await stat(join(root, 'private-child'))).mode & 0o777).toBe(0o700);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('checks process liveness for the current process', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(2_147_483_647)).toBe(false);
  });

  it('spawns detached processes', () => {
    const spawned = spawnDetached('node', ['-e', 'setTimeout(() => {}, 100)']);
    expect(typeof spawned.pid).toBe('number');
  });
});

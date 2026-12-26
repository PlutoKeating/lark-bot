import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { loadRuntimeEnv } from '../../src/config/env.js';
import {
  installGuardian,
  launchdPlist,
  readGuardianUnit,
  resolveGuardianCliEntry,
  systemdUnit,
  windowsStartupCmd,
} from '../../src/guardian/install.js';
import { guardianStatePath, loadGuardianState, newGuardianState } from '../../src/guardian/state.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('guardian service units', () => {
  const command = ['/usr/bin/env', 'PATH=/opt/my node/bin:/usr/bin', 'node', '/app/dist/cli.js', 'guardian', 'run'];

  it('renders a systemd user unit', () => {
    const unit = systemdUnit(command);
    expect(unit).toContain(
      'ExecStart=/usr/bin/env "PATH=/opt/my node/bin:/usr/bin" node /app/dist/cli.js guardian run\n',
    );
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=default.target');
  });

  it('renders a launchd plist', () => {
    const plist = launchdPlist(command);
    expect(plist).toContain('<key>Label</key><string>io.lark-bot-guardian</string>');
    expect(plist).toContain('<string>PATH=/opt/my node/bin:/usr/bin</string>\n    <string>node</string>');
    expect(plist).toContain('<key>KeepAlive</key><true/>');
  });

  it('looks node up on PATH in the Windows startup script, the installing one first', () => {
    const cmd = windowsStartupCmd('C:\\mise\\node\\22.22.2\\node.exe', 'C:\\app\\dist\\cli.js', 'D:\\bots');
    expect(cmd).toContain([
      'set "LARK_BOT_HOME=D:\\bots"',
      'set "PATH=C:\\mise\\node\\22.22.2;%PATH%"',
      'start "" /b node "C:\\app\\dist\\cli.js" guardian run',
    ].join('\r\n'));
  });

  it('keeps a user name outside ASCII out of the Windows startup script', () => {
    const cmd = windowsStartupCmd(
      'C:\\Users\\测试\\node\\node.exe', 'c:\\users\\测试\\.lark-bot\\cli.js',
      'C:\\Users\\测试\\.lark-bot', 'C:\\Users\\测试',
    );
    expect(cmd).toContain('set "PATH=%USERPROFILE%\\node;%PATH%"');
    expect(cmd).toContain('node "%USERPROFILE%\\.lark-bot\\cli.js"');
    expect(Buffer.from(cmd).every((byte) => byte < 128)).toBe(true);
  });

  it('persists the profile mapping without touching the service manager (dry run)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'guardian-install-dry-'));
    tempDirs.push(dir);
    const env = loadRuntimeEnv({ LARK_BOT_HOME: dir });
    const result = await installGuardian({
      env,
      profile: 'work',
      rootOverride: dir,
      dryRun: true,
    });
    expect(result.ok).toBe(true);
    const state = await loadGuardianState(
      guardianStatePath(dir),
      newGuardianState(),
    );
    expect(state.profile).toBe('work');
  });

  it('goes on watching its bot when it is installed again without naming one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'guardian-install-again-'));
    tempDirs.push(dir);
    const env = loadRuntimeEnv({ LARK_BOT_HOME: dir });
    const watched = async () => (await loadGuardianState(guardianStatePath(dir), newGuardianState())).profile;
    await installGuardian({ env, profile: 'work', rootOverride: dir, dryRun: true });
    await installGuardian({ env, rootOverride: dir, dryRun: true });
    expect(await watched()).toBe('work');
    await installGuardian({ env, profile: 'other', rootOverride: dir, dryRun: true });
    expect(await watched()).toBe('other');
  });

  it('prefers the installed package for the service CLI entry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'guardian-install-entry-'));
    tempDirs.push(dir);
    const paths = resolveAppPaths(dir);
    // Without an installed package the running one is used as fallback.
    expect(resolveGuardianCliEntry(paths)).toContain(join('dist', 'cli.js'));
    expect(resolveGuardianCliEntry(paths).startsWith(dir)).toBe(false);

    const cliPath = join(paths.appDir, 'node_modules', 'hailit', 'dist', 'cli.js');
    await mkdir(dirname(cliPath), { recursive: true });
    await writeFile(cliPath, '// placeholder\n', 'utf8');
    expect(resolveGuardianCliEntry(paths)).toBe(cliPath);
  });

  it('writes and removes the systemd unit on Linux', async () => {
    if (process.platform !== 'linux') return;
    const dir = await mkdtemp(join(tmpdir(), 'guardian-install-linux-'));
    tempDirs.push(dir);
    const env = loadRuntimeEnv({ LARK_BOT_HOME: dir });
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const result = await installGuardian({
      env,
      profile: 'demo',
      rootOverride: dir,
      run,
    });
    expect(result.ok).toBe(true);
    const unit = await readGuardianUnit('linux', dir);
    expect(unit).toContain(`LARK_BOT_HOME=${dir}`);
    expect(unit).toContain('guardian run');
    expect(run).toHaveBeenCalledWith('systemctl', expect.arrayContaining(['--user', 'enable']));
    const { uninstallGuardian } = await import('../../src/guardian/install.js');
    const removed = await uninstallGuardian({ env, rootOverride: dir, run });
    expect(removed.ok).toBe(true);
    expect(await readGuardianUnit('linux', dir)).toBeUndefined();
  });
});

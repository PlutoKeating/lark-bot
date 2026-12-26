import { execFile } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLeave } from '../../../src/cli/commands/leave.js';
import { resolveAppPaths, type AppPaths } from '../../../src/config/app-paths.js';
import { Linger } from '../../../src/service/linger.js';
import type { ServiceManager } from '../../../src/service/manager.js';
import type { CommandRunner } from '../../../src/service/types.js';

let home: string;
let paths: AppPaths;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'leave-'));
  paths = resolveAppPaths(join(home, '.lark-bot'));
  await mkdir(paths.serviceDir, { recursive: true });
});
afterEach(() => rm(home, { recursive: true, force: true }));

/** A computer whose user has or has not let services run without a login. */
function computer(on: boolean) {
  const run = vi.fn<CommandRunner>(async (_command, [action]) => {
    if (action === 'enable-linger') on = true;
    if (action === 'disable-linger') on = false;
    return { code: 0, stdout: on ? 'yes\n' : 'no\n', stderr: '' };
  });
  return { run, on: () => on };
}

async function leave(services: Record<string, { packaged?: boolean }>, options: { packaged?: boolean }, run: CommandRunner) {
  for (const profile of Object.keys(services)) await writeFile(paths.serviceMetadataFile(profile), '{}');
  const uninstallGuardian = vi.fn(async () => undefined);
  await runLeave(options, {
    paths, platform: 'linux', run, uninstallGuardian,
    service: (profile) => ({
      readMetadata: async () => ({ profile, platform: 'linux-systemd', version: '1', ...services[profile] }),
      uninstall: async () => { await rm(paths.serviceMetadataFile(profile)); },
    }) as unknown as ServiceManager,
  });
  const left = [];
  for (const profile of Object.keys(services)) if (await access(paths.serviceMetadataFile(profile)).then(() => true, () => false)) left.push(profile);
  return { left, guardian: uninstallGuardian.mock.calls.length === 0 };
}

describe('leave', () => {
  it('takes everything with it and leaves starting before login as it was', async () => {
    for (const before of [false, true]) {
      const { run, on } = computer(before);
      await new Linger(paths.serviceDir, run).enable();
      expect(on()).toBe(true);
      expect(await leave({ default: {}, work: { packaged: true } }, {}, run)).toEqual({ left: [], guardian: false });
      expect(on()).toBe(before);
    }
  });

  it('takes only what the installer set up when that is removed', async () => {
    const { run, on } = computer(false);
    await new Linger(paths.serviceDir, run).enable();
    expect(await leave({ default: {}, work: { packaged: true } }, { packaged: true }, run)).toEqual({ left: ['default'], guardian: true });
    expect(await leave({ default: {} }, { packaged: true }, run)).toEqual({ left: ['default'], guardian: true });
    expect(on()).toBe(true);
    await rm(paths.serviceMetadataFile('default'));
    expect(await leave({ work: { packaged: true } }, { packaged: true }, run)).toEqual({ left: [], guardian: false });
    expect(on()).toBe(false);
  });
});

describe.runIf(process.platform === 'linux')('removing the Debian package', () => {
  async function remove(action: string): Promise<string> {
    const bin = join(home, 'bin');
    const log = join(home, 'log');
    await mkdir(bin, { recursive: true });
    await writeFile(log, '');
    for (const [name, body] of Object.entries({
      getent: `echo "me:x:1000:1000::${home}:/bin/sh"; echo "other:x:1001:1001::${home}/none:/bin/sh"`,
      // Everything the package runs as the user, except its program.
      runuser: `shift 5; while :; do case "$1" in *=*) shift;; *) break;; esac; done; case "$1" in /opt/*) echo "$@" >> ${log};; *) "$@";; esac`,
      loginctl: `echo "loginctl $@" >> ${log}`,
    })) {
      await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`);
      await chmod(join(bin, name), 0o755);
    }
    await promisify(execFile)('sh', [join(import.meta.dirname, '../../../packaging/linux/prerm'), action], { env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
    return readFile(log, 'utf8');
  }

  it('turns starting before login off again only when nothing of HailIt is left', async () => {
    await writeFile(join(paths.serviceDir, 'linger'), '');
    await writeFile(paths.serviceIntentFile('default'), '{}');
    await writeFile(paths.serviceMetadataFile('default'), '{}');
    expect(await remove('upgrade')).toBe('');
    expect(await remove('remove')).toBe('/opt/hailit/hailit leave --packaged\n');
    await rm(paths.serviceMetadataFile('default'));
    expect(await remove('remove')).toBe('/opt/hailit/hailit leave --packaged\nloginctl disable-linger me\n');
    expect(await remove('remove')).toBe('/opt/hailit/hailit leave --packaged\n');
  });
});

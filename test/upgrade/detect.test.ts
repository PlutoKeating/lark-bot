import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { detectUpgradeState } from '../../src/upgrade/detect.js';
import { guardianServiceFilePath } from '../../src/guardian/install.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'upgrade-detect-'));
  tempDirs.push(home);
  return home;
}

const cli = 'node /home/x/node_modules/lark-bot/dist/cli.js';

describe('detectUpgradeState', () => {
  it('reports the installed version, no running processes and no guardian', async () => {
    const home = await makeHome();
    const paths = resolveAppPaths(home);
    const manifest = join(paths.appDir, 'node_modules', 'lark-bot', 'package.json');
    await mkdir(dirname(manifest), { recursive: true });
    await writeFile(manifest, JSON.stringify({ name: 'lark-bot', version: '0.10.2' }), 'utf8');

    const state = await detectUpgradeState({
      paths, profile: 'default', guardianRoot: home, listProcessesFn: async () => [],
    });

    expect(state.installed).toBe('0.10.2');
    expect(state.bots).toEqual([{ profile: 'default', process: undefined }]);
    expect(state.guardian.installed).toBe(false);
    expect(state.guardian.running).toBe(false);
    expect(state.heartbeatFresh).toBe(false);
  });

  it('knows an installation that never happened', async () => {
    const home = await makeHome();
    const state = await detectUpgradeState({
      paths: resolveAppPaths(home), profile: 'default', guardianRoot: home, listProcessesFn: async () => [],
    });
    expect(state.installed).toBeUndefined();
  });

  it('detects every running bot, the named one last, and a running guardian', async () => {
    const home = await makeHome();
    const state = await detectUpgradeState({
      paths: resolveAppPaths(home),
      profile: 'default',
      otherProfiles: ['work', 'idle'],
      guardianRoot: home,
      listProcessesFn: async () => [
        { pid: 1001, cmdline: `${cli} start` },
        { pid: 1002, cmdline: `${cli} start --profile work` },
        { pid: 1003, cmdline: `${cli} guardian run` },
      ],
    });

    expect(state.bots.map((bot) => [bot.profile, bot.process?.pid])).toEqual([['work', 1002], ['idle', undefined], ['default', 1001]]);
    expect(state.guardian.running).toBe(true);
  });

  it('never treats another command of the bot as the bot being up', async () => {
    const home = await makeHome();
    const state = await detectUpgradeState({
      paths: resolveAppPaths(home),
      profile: 'default',
      guardianRoot: home,
      listProcessesFn: async () => [{ pid: 2001, cmdline: `${cli} upgrade --profile default` }],
    });

    expect(state.bots[0]?.process).toBeUndefined();
  });

  it('detects a pre-existing guardian service entry', async () => {
    const home = await makeHome();
    const serviceFile = guardianServiceFilePath(process.platform, home);
    await mkdir(dirname(serviceFile), { recursive: true });
    await writeFile(serviceFile, '# unit', 'utf8');

    const state = await detectUpgradeState({
      paths: resolveAppPaths(home), profile: 'default', guardianRoot: home, listProcessesFn: async () => [],
    });
    expect(state.guardian.installed).toBe(true);
  });
});

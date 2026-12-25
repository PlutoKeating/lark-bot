import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotFleetStore } from '../../../src/bot/fleet-store.js';
import { runUpgrade } from '../../../src/cli/commands/upgrade.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup(installed: string | undefined, latest: string | undefined) {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-upgrade-'));
  roots.push(root);
  if (installed) {
    const dir = join(root, 'app', 'node_modules', 'lark-bot');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'lark-bot', version: installed }));
  }
  const output: string[] = [];
  const restarted: string[] = [];
  const deps = {
    env: { LARK_BOT_HOME: root },
    output: (text: string) => { output.push(text); },
    latest: async () => latest,
    install: vi.fn(async () => {}),
    serviceFor: (profile: string) => ({
      restartIfWanted: async () => {
        restarted.push(profile);
        return profile === 'stopped' ? undefined : {
          name: profile, platform: 'linux-systemd' as const, installed: true, autostartEnabled: true,
          state: 'running' as const, detail: 'running', pid: undefined, restarts: undefined,
        };
      },
    }),
  };
  return { root, deps, output, restarted };
}

describe('runUpgrade', () => {
  it('installs the latest version and restarts every bot', async () => {
    const { root, deps, output, restarted } = await setup('0.1.0', '0.2.0');
    const fleet = new BotFleetStore(join(root, 'fleet.json'));
    for (const name of ['default', 'stopped']) await fleet.add(name);
    await runUpgrade({}, deps);
    expect(deps.install).toHaveBeenCalledWith(expect.anything(), 'lark-bot@0.2.0', expect.anything());
    expect(restarted).toEqual(['default', 'stopped']);
    expect(output.join('')).toContain('default：已重启');
    expect(output.join('')).not.toContain('stopped：');
  });

  it('changes nothing with --check or when already up to date', async () => {
    const available = await setup('0.1.0', '0.2.0');
    await runUpgrade({ check: true }, available.deps);
    expect(available.output.join('')).toContain('有新版本 0.2.0');
    const current = await setup('0.2.0', '0.2.0');
    await runUpgrade({}, current.deps);
    expect(current.output.join('')).toContain('已是最新版本');
    for (const { deps, restarted } of [available, current]) {
      expect(deps.install).not.toHaveBeenCalled();
      expect(restarted).toEqual([]);
    }
  });

  it('says what is missing', async () => {
    await expect(runUpgrade({}, (await setup(undefined, '0.2.0')).deps)).rejects.toThrow('setup');
    await expect(runUpgrade({}, (await setup('0.1.0', undefined)).deps)).rejects.toThrow('检查网络');
  });
});

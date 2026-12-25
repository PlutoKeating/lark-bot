import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSetup, type SetupDeps } from '../../../src/cli/commands/setup.js';
import type { ServiceStatus } from '../../../src/service/types.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const status = (state: ServiceStatus['state']): ServiceStatus => ({
  name: 'lark-bot-default', platform: 'linux-systemd', installed: true, autostartEnabled: true,
  state, detail: state, pid: undefined, restarts: undefined,
});

async function setup(overrides: Partial<SetupDeps> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-setup-'));
  roots.push(root);
  const steps: string[] = [];
  const output: string[] = [];
  const deps = {
    env: { LARK_BOT_HOME: root },
    output: (text: string) => { output.push(text); },
    install: vi.fn(async () => { steps.push('package'); }),
    ensureProfile: vi.fn(async () => { steps.push('app'); return true; }),
    service: { install: vi.fn(async () => { steps.push('service'); return status('running'); }) },
    installGuardian: vi.fn(async () => { steps.push('guardian'); return { ok: true, messages: ['守护状态已写入'] }; }),
    ...overrides,
  };
  return { deps, steps, output };
}

describe('runSetup', () => {
  it('installs the package, binds the Feishu app and starts the service', async () => {
    const { deps, steps, output } = await setup();
    await runSetup({ profile: 'work' }, deps);
    expect(steps).toEqual(['package', 'app', 'service', 'guardian']);
    expect(deps.ensureProfile).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ profileName: 'work', allowOnboarding: true }));
    expect(deps.installGuardian).toHaveBeenCalledWith(expect.objectContaining({ profile: 'work' }));
    expect(output.join('')).toContain('机器人已在后台运行');
    expect(output.join('')).toContain('守护状态已写入');
    expect(output.join('')).toContain('安全网守护已默认安装');
  });

  it('skips the safety-net guardian when it is disabled', async () => {
    const { deps, output } = await setup();
    await runSetup({ guardian: false }, deps);
    expect(deps.installGuardian).not.toHaveBeenCalled();
    expect(output.join('')).toContain('未安装安全网守护（--no-guardian）');
  });

  it('finishes with a hint when the guardian cannot be registered', async () => {
    const { deps, output } = await setup({ installGuardian: async () => ({ ok: false, messages: ['请手动执行'] }) });
    await runSetup({}, deps);
    expect(output.join('')).toContain('guardian 服务未完全启用');
  });

  it('uses the credentials it is given, and only a complete pair', async () => {
    const { deps } = await setup();
    await runSetup({ appId: 'cli_a', appSecret: 's' }, deps);
    expect(deps.ensureProfile).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      env: expect.objectContaining({ appId: 'cli_a', appSecret: 's' }),
    }));
    await expect(runSetup({ appId: 'cli_a' }, deps)).rejects.toThrow('--app-secret');
  });

  it('fails when the service does not run', async () => {
    const { deps } = await setup({ service: { install: async () => status('stopped') } });
    await expect(runSetup({}, deps)).rejects.toThrow('service logs --profile default');
  });
});

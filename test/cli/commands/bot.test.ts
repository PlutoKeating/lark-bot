import { access, mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentChoices } from '../../../src/agents/choices.js';
import { runBotCommand } from '../../../src/cli/commands/bot.js';
import type { ServiceStatus } from '../../../src/service/types.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const running = (name: string): ServiceStatus => ({
  name, platform: 'linux-systemd', installed: true, autostartEnabled: true,
  state: 'running', detail: 'running', pid: undefined, restarts: undefined,
});

describe('bot instance commands', () => {
  it('does not let fleet lifecycle remove the existing primary bot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-bot-primary-'));
    roots.push(root);
    await expect(runBotCommand('remove', { name: 'default' }, {
      env: { LARK_BOT_HOME: root },
    })).rejects.toThrow('默认主机器人不能');
  });

  it('adds an isolated profile/service and removes only credentials while preserving data', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-bot-command-'));
    roots.push(root);
    const output: string[] = [];
    const installApp = vi.fn().mockResolvedValue(undefined);
    const install = vi.fn().mockResolvedValue(running('lark-bot-reviewer'));
    const uninstall = vi.fn().mockResolvedValue({ ...running('lark-bot-reviewer'), state: 'stopped' });
    const serviceEnvs: NodeJS.ProcessEnv[] = [];
    const serviceFor = vi.fn().mockImplementation((profile: string, env: NodeJS.ProcessEnv) => {
      serviceEnvs.push(env);
      return { install, uninstall, status: vi.fn().mockResolvedValue(running(profile)) };
    });
    const ensureProfile = vi.fn().mockImplementation(async (store, options) => {
      await store.saveProfile(options.profileName, {
        tenant: 'feishu', appId: 'cli_reviewer', appSecret: 'secret',
      });
      return true;
    });
    const deps = {
      env: {
        LARK_BOT_HOME: root,
        LARK_BOT_APP_ID: 'cli_primary',
        LARK_BOT_APP_SECRET: 'primary-secret',
      }, output: (text: string) => output.push(text),
      install: installApp, ensureProfile, serviceFor, waitForIdentity: vi.fn().mockResolvedValue(undefined),
      findAgents: async () => [{ id: 'other', name: 'Other', homepage: '', ok: false }, { id: 'test', name: 'Test', homepage: '', ok: true }] as never,
    };

    await expect(runBotCommand('add', { name: 'reviewer', agent: 'other' }, deps)).rejects.toThrow('没有装好 Other');
    await expect(runBotCommand('add', { name: 'reviewer', agent: 'nobody' }, deps)).rejects.toThrow('可选：other、test');
    await runBotCommand('add', { name: 'reviewer', model: 'gateway/reviewer' }, deps);
    expect(installApp).toHaveBeenCalledOnce();
    expect(serviceFor).toHaveBeenLastCalledWith('reviewer', expect.anything());
    expect(serviceEnvs[0]?.LARK_BOT_APP_ID).toBeUndefined();
    expect(ensureProfile.mock.calls[0]?.[1].env.appId).toBeUndefined();
    expect(JSON.parse(await readFile(join(root, 'fleet.json'), 'utf8')).bots.reviewer).toMatchObject({ name: 'reviewer', enabled: true });
    await runBotCommand('list', {}, deps);
    expect(output.join('')).toMatch(/^reviewer\t.*\tgateway\/reviewer$/mu);
    await runBotCommand('status', { name: 'reviewer' }, deps);
    expect(output.join('')).toContain('model:   gateway/reviewer');
    const choices = new AgentChoices(join(root, 'profiles', 'reviewer', 'agents.json'));
    await choices.load();
    expect(choices.defaultAgent()).toBe('test');
    await mkdir(join(root, 'profiles', 'reviewer', 'archives'), { recursive: true });

    await runBotCommand('remove', { name: 'reviewer' }, deps);
    expect(uninstall).toHaveBeenCalled();
    expect(JSON.parse(await readFile(join(root, 'config.json'), 'utf8')).profiles.reviewer).toBeUndefined();
    expect(JSON.parse(await readFile(join(root, 'fleet.json'), 'utf8')).bots.reviewer).toBeUndefined();
    await access(join(root, 'profiles', 'reviewer', 'archives'));
    expect(output.join('')).toContain('会话/工作树数据保留');
  });

  it('rolls back fleet registration and credentials when the service cannot start', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-bot-rollback-'));
    roots.push(root);
    const ensureProfile = vi.fn().mockImplementation(async (store, options) => {
      await store.saveProfile(options.profileName, {
        tenant: 'feishu', appId: 'cli_bad', appSecret: 'secret',
      });
      return true;
    });
    const uninstall = vi.fn().mockResolvedValue({ ...running('lark-bot-broken'), state: 'stopped' });
    await expect(runBotCommand('add', { name: 'broken' }, {
      env: { LARK_BOT_HOME: root }, install: vi.fn().mockResolvedValue(undefined), ensureProfile,
      waitForIdentity: vi.fn().mockResolvedValue(undefined),
      serviceFor: () => ({
        install: vi.fn().mockRejectedValue(new Error('service failed')),
        status: vi.fn(), uninstall,
      }),
    })).rejects.toThrow('已回滚凭据与 fleet 注册');
    expect(JSON.parse(await readFile(join(root, 'config.json'), 'utf8')).profiles.broken).toBeUndefined();
    expect(JSON.parse(await readFile(join(root, 'fleet.json'), 'utf8')).bots.broken).toBeUndefined();
    expect(uninstall).toHaveBeenCalled();
  });

  it('rolls back a running service that never reaches a unique identity-ready state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-bot-identity-failure-'));
    roots.push(root);
    const uninstall = vi.fn().mockResolvedValue({ ...running('lark-bot-reviewer'), state: 'stopped' });
    const ensureProfile = vi.fn().mockImplementation(async (store, options) => {
      await store.saveProfile(options.profileName, {
        tenant: 'feishu', appId: 'cli_duplicate', appSecret: 'secret',
      });
      return true;
    });

    await expect(runBotCommand('add', { name: 'reviewer' }, {
      env: { LARK_BOT_HOME: root }, install: vi.fn().mockResolvedValue(undefined), ensureProfile,
      serviceFor: () => ({
        install: vi.fn().mockResolvedValue(running('lark-bot-reviewer')),
        status: vi.fn(), uninstall,
      }),
      waitForIdentity: vi.fn().mockRejectedValue(new Error('重复 bot open_id')),
    })).rejects.toThrow('已回滚凭据与 fleet 注册');

    expect(uninstall).toHaveBeenCalled();
    expect(JSON.parse(await readFile(join(root, 'fleet.json'), 'utf8')).bots.reviewer).toBeUndefined();
    expect(JSON.parse(await readFile(join(root, 'config.json'), 'utf8')).profiles.reviewer).toBeUndefined();
  });
});

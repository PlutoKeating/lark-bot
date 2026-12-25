import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentStub } from '../../fixtures/agent.js';
import { runDoctor as runDoctorCommand, type DoctorOptions } from '../../../src/cli/commands/doctor.js';
import { ConfigStore } from '../../../src/config/profile-store.js';
import { WorkspaceStore } from '../../../src/workspace/store.js';

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LARK_BOT_HOME;
  delete process.env.LARK_BOT_UPGRADE_CHECK;
  delete process.env.LARK_BOT_GROUP_NO_AT;
  process.exitCode = 0;
});

const runDoctor = (options: DoctorOptions): Promise<void> => runDoctorCommand({
  agents: [
    { id: 'test', name: 'Test Agent', homepage: 'https://example.com/test-agent', create: () => agentStub() },
    {
      id: 'other', name: 'Other Agent', homepage: 'https://example.com/other-agent',
      create: () => agentStub({ checkAvailability: async () => ({ ok: false, error: 'not found', version: undefined }) }),
    },
  ],
  service: { readMetadata: async () => undefined, status: vi.fn() },
  ...options,
});

describe('runDoctor', () => {
  it('reports an existing profile and agent availability', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-doctor-'));
    process.env.LARK_BOT_HOME = root;
    process.env.LARK_BOT_UPGRADE_CHECK = '0';
    const store = new ConfigStore(join(root, 'config.json'));
    await store.load();
    await store.saveProfile('default', {
      tenant: 'feishu',
      appId: 'cli_test',
      appSecret: 'secret',
      workspace: join(root, 'workspace'),
    });

    const outputChunks: string[] = [];
    try {
      await runDoctor({ version: 'test', output: (text) => outputChunks.push(text) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }

    const output = outputChunks.join('');
    expect(output).toContain('config: ok');
    expect(output).toContain('app_secret=present');
    expect(output).toContain('agent test: ok (Test Agent test)');
    expect(output).toContain('agent other: not found — Other Agent: https://example.com/other-agent');
    expect(output).toContain('service: not installed');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('reports the background service, also when its system entry is gone', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-doctor-service-'));
    process.env.LARK_BOT_HOME = root;
    process.env.LARK_BOT_UPGRADE_CHECK = '0';
    const output: string[] = [];
    try {
      await runDoctor({
        output: (text) => output.push(text),
        service: {
          readMetadata: async () => ({ profile: 'default', platform: 'linux-systemd' }),
          status: async () => ({
            name: 'lark-bot-default', platform: 'linux-systemd', installed: false, autostartEnabled: false,
            state: 'stopped', detail: 'missing', pid: undefined, restarts: undefined,
          }),
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(output.join('')).toContain('service: stopped (linux-systemd; autostart=off)');
    expect(output.join('')).toContain('service install --profile default');
  });

  it('marks missing profiles as a critical diagnostic', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-doctor-empty-'));
    process.env.LARK_BOT_HOME = root;
    process.env.LARK_BOT_UPGRADE_CHECK = '0';
    const outputChunks: string[] = [];

    try {
      await runDoctor({ version: 'test', output: (text) => outputChunks.push(text) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }

    expect(process.exitCode).toBe(1);
  });

  it('reports an update reminder when a newer version is available', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-doctor-upgrade-'));
    process.env.LARK_BOT_HOME = root;
    process.env.LARK_BOT_UPGRADE_CHECK = '1';
    const probe = vi.fn().mockResolvedValue('9.9.9');
    const outputChunks: string[] = [];
    try {
      await runDoctor({
        version: '0.13.1',
        output: (text) => outputChunks.push(text),
        probeLatestFn: probe,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    const output = outputChunks.join('');
    expect(output).toContain('upgrade: 有新版本 9.9.9（当前 0.13.1）');
    expect(output).toContain('lark-bot@latest upgrade');
    expect(probe).toHaveBeenCalledWith('lark-bot');
  });

  it('skips the update reminder when disabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-doctor-no-upgrade-'));
    process.env.LARK_BOT_HOME = root;
    process.env.LARK_BOT_UPGRADE_CHECK = '0';
    const probe = vi.fn().mockResolvedValue('9.9.9');
    const outputChunks: string[] = [];
    try {
      await runDoctor({
        version: '0.13.1',
        output: (text) => outputChunks.push(text),
        probeLatestFn: probe,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(outputChunks.join('')).not.toContain('upgrade:');
    expect(probe).not.toHaveBeenCalled();
  });

  it('reports whether groups are heard without a mention once a project has one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-doctor-group-'));
    process.env.LARK_BOT_HOME = root;
    process.env.LARK_BOT_UPGRADE_CHECK = '0';
    const store = new ConfigStore(join(root, 'config.json'));
    await store.load();
    await store.saveProfile('default', { tenant: 'feishu', appId: 'cli_test', appSecret: 'secret', workspace: root });
    const missingPermissionsFn = vi.fn().mockResolvedValue(['im:message.group_msg']);
    const report = async (): Promise<string> => {
      const output: string[] = [];
      await runDoctor({ version: 'test', output: (text) => output.push(text), missingPermissionsFn });
      return output.join('');
    };
    try {
      expect(await report()).not.toContain('app_permissions');
      const workspaces = new WorkspaceStore(join(root, 'profiles', 'default', 'workspaces.json'));
      workspaces.bindProject({ chatId: 'oc_group', name: 'shop', cwd: root, members: ['ou'], lastOpened: 1 });
      await workspaces.flush();
      expect(await report()).toContain('app_permissions: missing im:message.group_msg');
      missingPermissionsFn.mockRejectedValue(new Error('offline'));
      expect(await report()).toContain('app_permissions: unknown (offline)');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatServiceStatus, runServiceCommand } from '../../../src/cli/commands/service.js';
import type { ServiceManager } from '../../../src/service/manager.js';
import type { ServiceStatus } from '../../../src/service/types.js';

const RUNNING: ServiceStatus = {
  name: 'lark-bot-default',
  platform: 'linux-systemd',
  installed: true,
  autostartEnabled: true,
  state: 'running',
  detail: 'active',
  pid: 42,
  restarts: 1,
};

afterEach(() => {
  process.exitCode = undefined;
});

describe('service CLI', () => {
  it('prints lifecycle status with the heartbeat age', async () => {
    const output = vi.fn();
    const manager = { status: vi.fn().mockResolvedValue(RUNNING) } as unknown as ServiceManager;
    await runServiceCommand('status', {}, {
      manager,
      output,
      heartbeat: async () => ({ pid: 1, startedAt: new Date().toISOString(), ts: Date.now() - 1_250 }),
    });
    expect(output).toHaveBeenCalledWith(expect.stringContaining('pid:       42'));
    expect(output).toHaveBeenCalledWith(expect.stringMatching(/heartbeat: 12\d\dms/u));
    expect(process.exitCode).toBeUndefined();
  });

  it('puts the credentials into the configuration before it installs the service', async () => {
    const steps: string[] = [];
    const manager = { install: async () => { steps.push('install'); return RUNNING; } } as unknown as ServiceManager;
    await runServiceCommand('install', { profile: 'work' }, {
      manager, output: vi.fn(), heartbeat: async () => undefined,
      ensureConfigured: async ({ profile }) => { steps.push(`configure ${profile}`); },
    });
    expect(steps).toEqual(['configure work', 'install']);
  });

  it('delegates stop and reports failures without throwing', async () => {
    const output = vi.fn();
    const manager = { stop: vi.fn().mockRejectedValue(new Error('stop failed')) } as unknown as ServiceManager;
    await runServiceCommand('stop', {}, { manager, output });
    expect(output).toHaveBeenCalledWith('stop failed\n');
    expect(process.exitCode).toBe(1);
  });

  it('reads and follows the service log path', async () => {
    const output = vi.fn();
    const followLog = vi.fn().mockResolvedValue(undefined);
    const manager = {
      logs: vi.fn().mockResolvedValue({ path: '/tmp/service.log', text: 'tail' }),
    } as unknown as ServiceManager;
    await runServiceCommand('logs', { lines: 12, follow: true }, { manager, output, followLog });
    expect(manager.logs).toHaveBeenCalledWith(12);
    expect(followLog).toHaveBeenCalledWith('/tmp/service.log', 12);
  });
});

describe('formatServiceStatus', () => {
  it('renders platform, pid and restart counters', () => {
    const text = formatServiceStatus(RUNNING, undefined);
    expect(text).toContain('platform:  linux-systemd');
    expect(text).toContain('pid:       42');
    expect(text).toContain('restarts:  1');
  });
});

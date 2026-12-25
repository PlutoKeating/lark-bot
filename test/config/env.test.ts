import { describe, expect, it } from 'vitest';
import { loadRuntimeEnv } from '../../src/config/env.js';

describe('loadRuntimeEnv', () => {
  it('uses safe defaults', () => {
    const env = loadRuntimeEnv({});

    expect(env.home.endsWith('.lark-bot')).toBe(true);
    expect(env.tenant).toBe('feishu');
    expect(env.agentCommands).toEqual({});
    expect(env.planGate).toBe(true);
    expect(loadRuntimeEnv({ LARK_BOT_PLAN_GATE: 'off' }).planGate).toBe(false);
    expect(env.runTimeoutMs).toBe(300_000);
    expect(env.stopGraceMs).toBe(5_000);
    expect(env.groupNoAt).toBe(false);
    expect(env.botHandoffMax).toBe(6);
    expect(env.notificationDefault).toBe('off');
    expect(env.permissionDefault).toBe('ask');
    expect(env.heartbeatMs).toBe(5_000);
    expect(env.guardianDisabled).toBe(false);
    expect(env.guardianProfile).toBe('default');
    expect(env.guardianPollMs).toBe(2_000);
    expect(env.guardianStaleMs).toBe(15_000);
    expect(env.guardianEngineDeadMs).toBe(120_000);
  });

  it('parses the defaults for concurrency and notifications', () => {
    const env = loadRuntimeEnv({
      LARK_BOT_SCOPE_CONCURRENCY: '4',
      LARK_BOT_NOTIFICATION_DEFAULT: 'completed',
    });
    expect(env.scopeConcurrency).toBe(4);
    expect(env.notificationDefault).toBe('completed');
    expect(() => loadRuntimeEnv({ LARK_BOT_NOTIFICATION_DEFAULT: 'sometimes' })).toThrow(
      /LARK_BOT_NOTIFICATION_DEFAULT/,
    );
  });

  it('parses the executables of agents and the tenant', () => {
    const env = loadRuntimeEnv({
      LARK_BOT_TENANT: 'lark',
      LARK_BOT_OPENCODE_COMMAND: '/opt/opencode',
      LARK_BOT_UNKNOWN_COMMAND: '/opt/unknown',
      LARK_BOT_RUN_TIMEOUT_MS: '120000',
      LARK_BOT_STOP_GRACE_MS: '2000',
    });

    expect(env.tenant).toBe('lark');
    expect(env).toMatchObject({ agentCommands: { opencode: '/opt/opencode' } });
    expect(env.runTimeoutMs).toBe(120_000);
    expect(env.stopGraceMs).toBe(2_000);
  });

  it('rejects invalid tenant and timeout values', () => {
    expect(() => loadRuntimeEnv({ LARK_BOT_TENANT: 'invalid' })).toThrow(
      /LARK_BOT_TENANT/,
    );
    expect(() => loadRuntimeEnv({ LARK_BOT_RUN_TIMEOUT_MS: '-1' })).toThrow(
      /LARK_BOT_RUN_TIMEOUT_MS/,
    );
    expect(() => loadRuntimeEnv({ LARK_BOT_STOP_GRACE_MS: 'invalid' })).toThrow(
      /LARK_BOT_STOP_GRACE_MS/,
    );
    expect(() => loadRuntimeEnv({ LARK_BOT_GUARDIAN_POLL_MS: '0' })).toThrow(
      /LARK_BOT_GUARDIAN_POLL_MS/,
    );
  });

  it('parses guardian tuning variables', () => {
    const env = loadRuntimeEnv({
      LARK_BOT_GUARDIAN_DISABLED: '1',
      LARK_BOT_GUARDIAN_PROFILE: 'demo',
      LARK_BOT_GUARDIAN_POLL_MS: '3000',
      LARK_BOT_GUARDIAN_STALE_MS: '20000',
      LARK_BOT_GUARDIAN_ENGINE_DEAD_MS: '180000',
      LARK_BOT_GUARDIAN_SAFE_TIMEOUT_MS: '60000',
      LARK_BOT_GUARDIAN_CARD_DENSITY: 'compact',
      LARK_BOT_HEARTBEAT_MS: '10000',
    });
    expect(env.guardianDisabled).toBe(true);
    expect(env.guardianProfile).toBe('demo');
    expect(env.guardianPollMs).toBe(3_000);
    expect(env.guardianStaleMs).toBe(20_000);
    expect(env.guardianEngineDeadMs).toBe(180_000);
    expect(env.guardianSafeTimeoutMs).toBe(60_000);
    expect(env.guardianCardDensity).toBe('compact');
    expect(env.heartbeatMs).toBe(10_000);
  });

  it('listens without a mention outside project groups only on request', () => {
    expect(loadRuntimeEnv({ LARK_BOT_GROUP_NO_AT: 'true' }).groupNoAt).toBe(true);
  });

  it('parses the trusted bot handoff limit and rejects an unsafe value', () => {
    expect(loadRuntimeEnv({ LARK_BOT_BOT_HANDOFF_MAX: '8' }).botHandoffMax).toBe(8);
    expect(() => loadRuntimeEnv({ LARK_BOT_BOT_HANDOFF_MAX: '1' })).toThrow(
      /LARK_BOT_BOT_HANDOFF_MAX/,
    );
  });

  it('parses every permission default and rejects unknown policies', () => {
    for (const policy of ['ask', 'allow', 'deny', 'bypass'] as const) {
      expect(loadRuntimeEnv({ LARK_BOT_PERMISSION_DEFAULT: policy }).permissionDefault).toBe(policy);
    }
    expect(loadRuntimeEnv({ LARK_BOT_PERMISSION_DEFAULT: ' ' }).permissionDefault).toBe('ask');
    expect(() => loadRuntimeEnv({ LARK_BOT_PERMISSION_DEFAULT: 'yolo' })).toThrow(
      /LARK_BOT_PERMISSION_DEFAULT/,
    );
  });
});

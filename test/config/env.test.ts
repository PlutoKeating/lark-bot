import { describe, expect, it } from 'vitest';
import { loadRuntimeEnv } from '../../src/config/env.js';

describe('loadRuntimeEnv', () => {
  it('uses safe defaults', () => {
    const env = loadRuntimeEnv({});

    expect(env.home.endsWith('.lark-bot')).toBe(true);
    expect(env.tenant).toBe('feishu');
    expect(env.agent).toBe('opencode');
    expect(env.agentCommand).toBeUndefined();
    expect(env.model).toBeUndefined();
    expect(env.runTimeoutMs).toBe(300_000);
    expect(env.stopGraceMs).toBe(5_000);
    expect(env.groupNoAt).toBe(false);
    expect(env.botHandoffMax).toBe(6);
    expect(env.notificationDefault).toBe('off');
    expect(env.permissionDefault).toBe('ask');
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

  it('parses the agent, the model and the tenant', () => {
    const env = loadRuntimeEnv({
      LARK_BOT_TENANT: 'lark',
      LARK_BOT_AGENT: 'opencode',
      LARK_BOT_AGENT_COMMAND: '/opt/opencode',
      LARK_BOT_MODEL: 'vendor/model-a',
      LARK_BOT_RUN_TIMEOUT_MS: '120000',
      LARK_BOT_STOP_GRACE_MS: '2000',
    });

    expect(env.tenant).toBe('lark');
    expect(env).toMatchObject({ agent: 'opencode', agentCommand: '/opt/opencode', model: 'vendor/model-a' });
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

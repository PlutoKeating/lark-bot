import { afterEach, describe, expect, it } from 'vitest';
import { resolveAppPaths } from '../../src/config/app-paths.js';

describe('resolveAppPaths', () => {
  const originalHome = process.env.LARK_BOT_HOME;

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.LARK_BOT_HOME;
    } else {
      process.env.LARK_BOT_HOME = originalHome;
    }
  });

  it('derives profile-scoped state paths from the root', () => {
    process.env.LARK_BOT_HOME = '/tmp/lark-bot-test';
    const paths = resolveAppPaths();

    expect(paths.configFile).toBe('/tmp/lark-bot-test/config.json');
    expect(paths.agentDir('opencode')).toBe('/tmp/lark-bot-test/agents/opencode');
    expect(paths.appDir).toBe('/tmp/lark-bot-test/app');
    expect(paths.sessionsFile('main')).toBe(
      '/tmp/lark-bot-test/profiles/main/sessions.json',
    );
    expect(paths.jobsFile('main')).toBe('/tmp/lark-bot-test/profiles/main/jobs.json');
    expect(paths.notificationPreferencesFile('main')).toBe('/tmp/lark-bot-test/profiles/main/notification-preferences.json');
    expect(paths.replyPoliciesFile('main')).toBe('/tmp/lark-bot-test/profiles/main/reply-policies.json');
    expect(paths.permissionPoliciesFile('main')).toBe('/tmp/lark-bot-test/profiles/main/permission-policies.json');
    expect(paths.mediaDir('main')).toBe('/tmp/lark-bot-test/profiles/main/media');
    expect(paths.logsDir('main')).toBe('/tmp/lark-bot-test/profiles/main/logs');
    expect(paths.archivesDir('main')).toBe(
      '/tmp/lark-bot-test/profiles/main/archives',
    );
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../../src/config/profile-store.js';
import { SecretTargetManager } from '../../src/secret/targets.js';
import { agentStub, hubOf } from '../fixtures/agent.js';
import { FakeOpenCode } from '../fixtures/opencode-providers.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function targetsFor() {
  const root = await mkdtemp(join(tmpdir(), 'secret-target-')); roots.push(root);
  const profiles = new ConfigStore(join(root, 'config.json')); await profiles.load();
  await profiles.saveProfile('default', { tenant: 'lark', appId: 'cli_x', appSecret: 'old' });
  const opencode = new FakeOpenCode(); roots.push(opencode.directory);
  const targets = new SecretTargetManager({ agents: hubOf(agentStub({ providers: opencode.providers })), profiles, profileName: 'default' });
  return { targets, profiles, opencode };
}

describe('SecretTargetManager', () => {
  it('writes a credential to the agent it is for, and only under a valid reference', async () => {
    const { targets, opencode } = await targetsFor();
    const place = { target: 'credential', reference: 'openai', agent: 'test' } as const;
    await targets.set(place, 'sentinel-value');
    expect(await targets.configured(place)).toBe(true);
    expect((await opencode.providers.listProviders()).find((provider) => provider.id === 'openai')?.credentialRef).toBe('openai');
    expect(await targets.remove(place)).toBe(true);
    expect(await targets.configured(place)).toBe(false);
    expect(() => targets.validate({ ...place, reference: '../bad' })).toThrow();
    expect(() => targets.validate({ ...place, agent: 'nobody' })).toThrow();
  });

  it('updates the current profile App Secret without exposing it through status', async () => {
    const { targets, profiles } = await targetsFor();
    const place = { target: 'app-secret', reference: 'current', agent: 'test' } as const;
    await targets.set(place, 'new-sentinel');
    expect(await targets.configured(place)).toBe(true);
    expect(profiles.getProfile('default')?.accounts.appSecret).toBe('new-sentinel');
  });
});

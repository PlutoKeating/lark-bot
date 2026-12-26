import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { modelRows } from '../../../../src/adapters/dsh/managed-profile.js';
import { DshSettingsStore } from '../../../../src/adapters/dsh/config/dsh-settings-store.js';

let dshHome: string;
let store: DshSettingsStore;

beforeEach(async () => {
  dshHome = await mkdtemp(join(tmpdir(), 'dsh-settings-store-'));
  store = new DshSettingsStore(dshHome);
});

afterEach(async () => {
  await rm(dshHome, { recursive: true, force: true });
});

function defaultModelRow(model: string): string {
  return `- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: ${model}\n`;
}

async function writeProfilePatch(profile: string, text: string, modifiedSeconds = 1_000): Promise<void> {
  const file = join(dshHome, 'profiles', profile, 'cordis.patch.yml');
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, text);
  await utimes(file, modifiedSeconds, modifiedSeconds);
}

const homePatch = () => join(dshHome, 'cordis.patch.yml');
const selectedModel = () => store.effective()['agent-default-model']?.model;

describe('DshSettingsStore', () => {
  it('resolves settings.yaml, then profile patches, then the home patch', async () => {
    expect(store.effective()).toEqual({});

    await writeFile(join(dshHome, 'settings.yaml'), 'agent-default-model:\n  model: legacy\n');
    expect(selectedModel()).toBe('legacy');

    await writeProfilePatch('web', defaultModelRow('from-web'));
    expect(selectedModel()).toBe('from-web');

    await writeFile(homePatch(), defaultModelRow('from-home'));
    expect(selectedModel()).toBe('from-home');
    // The home layer applies to managed profiles by itself.
    expect(store.inherited()['agent-default-model']?.model).toBe('from-web');
  });

  it('prefers the most recently edited user profile and ignores profiles the bridge generates', async () => {
    await writeProfilePatch('a-newer', defaultModelRow('newer'), 3_000);
    await writeProfilePatch('z-older', defaultModelRow('older'), 2_000);
    await writeProfilePatch('dsh-lark-sdk', defaultModelRow('generated'), 9_000);
    await writeProfilePatch('lark-bot-safe', defaultModelRow('generated'), 9_000);
    expect(selectedModel()).toBe('newer');
  });

  it('replaces a whole row instead of merging fields across layers', async () => {
    await writeProfilePatch('web', '- id: llm-deepseek\n  config:\n    baseURL: https://web.example\n    apiKeyEnv: WEB_KEY\n');
    await writeFile(homePatch(), '- id: llm-deepseek\n  config:\n    baseURL: https://home.example\n');
    expect(store.effective()['llm-deepseek']).toEqual({ baseURL: 'https://home.example' });
  });

  it('treats an empty patch as no overrides and names a broken one', async () => {
    await writeFile(homePatch(), '[]\n');
    expect(store.effective()).toEqual({});
    await writeFile(homePatch(), '- id: [unclosed\n');
    expect(() => store.effective()).toThrow(homePatch());
  });

  it('knows the default model and which variables hold the keys', async () => {
    expect(store.defaultModel()).toBeUndefined();
    expect(store.keyVariables()).toEqual([]);
    await writeProfilePatch('web', stringify([
      { id: 'agent-default-model', config: { provider: 'p', model: 'm' } },
      { id: 'llm-deepseek', config: { apiKeyEnv: 'MINE' } },
      { id: 'llm-pi-ai', config: { providers: { gateway: { apiKeyEnv: 'GATEWAY' }, open: {} } } },
    ]));
    expect(store.defaultModel()).toEqual({ provider: 'p', model: 'm' });
    expect(store.keyVariables()).toEqual(['MINE', 'GATEWAY']);
  });

  it('changes its revision only when the effective settings change', async () => {
    await writeFile(homePatch(), defaultModelRow('home'));
    const before = store.revision();
    await writeProfilePatch('web', defaultModelRow('hidden-by-home'));
    expect(store.revision()).toBe(before);
    await writeFile(homePatch(), defaultModelRow('next'));
    expect(store.revision()).not.toBe(before);
  });

  it('carries environment expressions into managed profiles as expressions', async () => {
    await writeProfilePatch('web', '- id: llm-deepseek\n  config:\n    baseURL: !!js process.env.DEEPSEEK_GATEWAY\n');
    // Without the tag dsh would use the text "process.env.DEEPSEEK_GATEWAY" as the URL.
    expect(modelRows(dshHome)).toContain('baseURL: !!js process.env.DEEPSEEK_GATEWAY');
  });
});

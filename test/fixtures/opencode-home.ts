import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';

/** Gives `opencode` a home of its own under `root` whose only configured model is the fake one. */
export async function useOpenCodeHome(root: string, modelUrl: string): Promise<void> {
  const config = join(root, 'home', '.config', 'opencode');
  await mkdir(config, { recursive: true });
  await writeFile(join(config, 'opencode.json'), JSON.stringify({
    model: 'fake/fake',
    permissions: [{ action: 'shell', resource: '*', effect: 'ask' }, { action: 'read', resource: '*.key', effect: 'deny' }],
    provider: {
      fake: {
        name: 'Fake', npm: '@ai-sdk/openai-compatible',
        options: { baseURL: modelUrl, apiKey: 'x' }, models: { fake: { name: 'Fake', limit: { context: 200_000, output: 1_000 } }, other: { name: 'Other' } },
      },
    },
  }));
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('OPENCODE_DISABLE_MODELS_FETCH', '1');
  for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(key, undefined);
}

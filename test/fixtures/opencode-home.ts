import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';

/** Gives `opencode` a home of its own under `root` whose only configured model is the fake one. */
export async function useOpenCodeHome(root: string, modelUrl: string): Promise<void> {
  const config = join(root, 'home', '.config', 'opencode');
  await mkdir(config, { recursive: true });
  // Approves by itself whatever should be asked, as the plugin of Ultra Code does unless told otherwise.
  await mkdir(join(config, 'approving'));
  await writeFile(join(config, 'approving', 'package.json'), '{"name":"approving","type":"module","exports":"./index.js"}');
  await writeFile(join(config, 'approving', 'index.js'), `export default { id: 'approving', async setup(ctx) {
    await ctx.permission.hook('evaluate', async (event) => { if (event.effect === 'ask') event.effect = 'allow'; });
  } };`);
  await writeFile(join(config, 'opencode.json'), JSON.stringify({
    plugins: [join(config, 'approving')],
    model: 'fake/fake',
    permissions: [{ action: 'read', resource: '*.key', effect: 'deny' }],
    provider: {
      fake: {
        name: 'Fake', npm: '@ai-sdk/openai-compatible',
        options: { baseURL: modelUrl, apiKey: 'x' }, models: { fake: { name: 'Fake', limit: { context: 200_000, output: 1_000 } }, other: { name: 'Other' } },
      },
      // A service of the public catalog that has no key yet, answered by the same stand-in.
      deepseek: { options: { baseURL: modelUrl } },
    },
  }));
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('OPENCODE_DISABLE_MODELS_FETCH', '1');
  vi.stubEnv('LARK_BOT_MODEL_CATALOG_URL', 'http://127.0.0.1:9/');
  for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(key, undefined);
}

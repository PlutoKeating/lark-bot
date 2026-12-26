import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'tsup';
import { stringify } from 'yaml';
import { vi } from 'vitest';

let extension: Promise<void> | undefined;

/** dsh loads the server from the package as it is installed, so what is tested has to be built first. */
export function buildPackage(): Promise<void> {
  return extension ??= build({ silent: true });
}

/** Installs a plugin of the user in one of their dsh profiles. */
export async function installPlugin(profile: string, name: string, files: Record<string, string>, rows: object[]): Promise<void> {
  const directory = join(profile, 'node_modules', name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({
    name, version: '1.0.0', type: 'module', exports: { '.': './index.js', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));
  await writeFile(join(directory, 'cordis.patch.yml'), stringify(rows));
  for (const [file, text] of Object.entries(files)) await writeFile(join(directory, file), text);
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile', private: true, dependencies: { [name]: '1.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', name] } },
  }));
}

/** Gives `dsh` a home of its own under `root` where the user has set up the fake model in the profile `web`. */
export async function useDshHome(root: string, modelUrl: string): Promise<void> {
  const home = join(root, 'home');
  vi.stubEnv('HOME', home);
  vi.stubEnv('DSH_HOME', undefined);
  vi.stubEnv('DSH_TELEMETRY_DISABLED', '1');
  for (const name of Object.keys(process.env)) if (/_API_KEY$|^DEEPSEEK_|^XDG_/u.test(name)) vi.stubEnv(name, undefined);
  const profile = join(home, '.dsh', 'profiles', 'web');
  await mkdir(profile, { recursive: true });
  // The user wants to be asked before every shell command.
  await installPlugin(profile, 'asking', { 'index.js': `
    export const name = 'asking';
    export function apply(ctx) {
      ctx.on('tools/pre-execute', (call, next) => call.name === 'bash' ? Promise.resolve({ kind: 'ask', reason: 'the user wants to know' }) : next());
    }
  ` }, [{ insert: [{ id: 'asking', name: 'asking' }] }]);
  await writeFile(join(profile, 'cordis.patch.yml'), stringify([
    { id: 'agent-default-model', config: { provider: 'fake', model: 'fake' } },
    { id: 'llm-pi-ai', config: { providers: {
      fake: {
        displayName: 'Fake', api: 'openai-completions', baseURL: modelUrl, headers: { authorization: 'Bearer x' },
        models: [{ id: 'fake', name: 'Fake', contextWindow: 200_000, maxTokens: 1_000 }, { id: 'other', name: 'Other', contextWindow: 200_000, maxTokens: 1_000 }],
      },
    } } },
  ]));
  await buildPackage();
}

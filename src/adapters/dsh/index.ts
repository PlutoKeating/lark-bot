import { homedir } from 'node:os';
import type { AgentDefinition } from '../types.js';
import { DshProviderManager } from './config/dsh-config.js';
import { resolveDshHome } from './config/dsh-runtime.js';
import { DshSettingsStore } from './config/dsh-settings-store.js';
import { readUserPlugins } from './config/dsh-user-plugins.js';
import { SdkDshAdapter } from './sdk-adapter.js';
import { ensureSdkProfile, resolveSdkLaunch } from './sdk-runtime.js';

/** Runs tasks on dsh's official SDK runtime, in a profile of its own that has the user's models and plugins. */
export const dsh: AgentDefinition = {
  id: 'dsh',
  name: 'DeepSeek Harness',
  homepage: 'https://github.com/deepseek-ai/deepseek-harness',
  create: ({ command, mcp }) => {
    const home = homedir();
    const dshHome = resolveDshHome(home);
    const settings = new DshSettingsStore(dshHome);
    const runtime = { home, ...(command === undefined ? {} : { command }) };
    return new SdkDshAdapter({
      launch: () => resolveSdkLaunch(runtime),
      providers: (listModels) => new DshProviderManager({ home, listModels }),
      ...(mcp === undefined ? {} : { tools: mcp }),
      revision: () => `${settings.revision()}${JSON.stringify(readUserPlugins(dshHome))}`,
      prepare: async () => {
        const ensured = await ensureSdkProfile(runtime);
        if (!ensured.ok) throw new Error(`could not prepare the dsh profile of lark-bot: ${ensured.error!}`);
      },
    });
  },
};

import { homedir } from 'node:os';
import { runCommand } from '../../service/command.js';
import type { AgentDefinition } from '../types.js';
import { resolveDshHome } from './config/dsh-runtime.js';
import { DshSettingsStore } from './config/dsh-settings-store.js';
import { readUserPlugins } from './config/dsh-user-plugins.js';
import { rememberDefault } from './last-default.js';
import { safeMode, serviceEnv } from './safe-mode.js';
import { SdkDshAdapter } from './sdk-adapter.js';
import { ensureSdkProfile, resolveSdkLaunch } from './sdk-runtime.js';

/** Runs tasks on dsh's official SDK runtime, in a profile of its own that has the user's models and plugins. */
export const dsh: AgentDefinition = {
  id: 'dsh',
  name: 'DeepSeek Harness',
  homepage: 'https://github.com/deepseek-ai/deepseek-harness',
  create: ({ command, mcp, stateDir }) => {
    const home = homedir();
    const dshHome = resolveDshHome(home);
    const settings = new DshSettingsStore(dshHome);
    const runtime = { home, ...(command === undefined ? {} : { command }) };
    const maxTokens = process.env.LARK_BOT_DSH_MAX_TOKENS;
    if (maxTokens && !/^[1-9]\d*$/u.test(maxTokens)) throw new Error(`LARK_BOT_DSH_MAX_TOKENS must be a positive integer, got "${maxTokens}"`);
    return new SdkDshAdapter({
      ...(maxTokens ? { maxTokens: Number(maxTokens) } : {}),
      launch: () => resolveSdkLaunch(runtime),
      onDefault: (route) => rememberDefault(stateDir, route),
      ...(mcp === undefined ? {} : { tools: mcp }),
      revision: () => `${settings.revision()}${JSON.stringify(readUserPlugins(dshHome))}`,
      prepare: async () => {
        const ensured = await ensureSdkProfile(runtime);
        if (!ensured.ok) throw new Error(`could not prepare the dsh profile of lark-bot: ${ensured.error!}`);
      },
    });
  },
  safeMode,
  serviceEnv,
  async diagnose({ command }) {
    const home = homedir();
    const { plugins } = readUserPlugins(resolveDshHome(home));
    if (plugins.length === 0) return [];
    const launch = resolveSdkLaunch({ home, ...(command === undefined ? {} : { command }) });
    const { stderr } = await runCommand(launch.command, [...launch.args, '--dump-config']);
    return plugins.map(({ name, version, profile }) => {
      const skipped = stderr.split('\n').find((line) => line.includes(`skipping profile bundle "${name}"`));
      return skipped === undefined
        ? `plugin: ok ${name}@${version}（来自 profile ${profile}）`
        : `plugin: ⚠️ ${name}@${version} 没有载入：${skipped}`;
    });
  },
};

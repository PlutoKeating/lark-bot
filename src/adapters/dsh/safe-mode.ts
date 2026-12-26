import { homedir } from 'node:os';
import type { AgentAdapterOptions, AgentSafeMode } from '../types.js';
import { DshAdapter } from './adapter.js';
import { resolveDshHome } from './config/dsh-runtime.js';
import { DshSettingsStore, SHIPPED_DEFAULT } from './config/dsh-settings-store.js';
import { readUserPlugins } from './config/dsh-user-plugins.js';
import { lastDefault } from './last-default.js';
import { resolveManagedLaunch } from './managed-profile.js';
import { ensureSafeProfile, probeSafeProfile, safeProfileName } from './safe-profile.js';
import { SdkDshAdapter } from './sdk-adapter.js';
import { DEFAULT_SAFE_SDK_PROFILE, ensureSdkProfile, resolveSdkLaunch } from './sdk-runtime.js';

const SAFE_PROFILE_OF = 'lark-bot';

/** dsh with its official core alone: no plugins of the user, and nothing of the bridge, which may be what broke. */
export function safeMode({ command, stateDir }: AgentAdapterOptions): AgentSafeMode {
  const home = homedir();
  const runtime = { home, ...(command === undefined ? {} : { command }) };
  return {
    async start() {
      await ensureSafeProfile({ home, dshProfile: SAFE_PROFILE_OF });
      const headless = resolveManagedLaunch({ ...runtime, profile: safeProfileName(SAFE_PROFILE_OF) });
      const probe = await probeSafeProfile({ launch: headless });
      if (!probe.ok) throw new Error(probe.error);
      const sdk = { ...runtime, profile: DEFAULT_SAFE_SDK_PROFILE, bridgeTools: false };
      const ensured = await ensureSdkProfile(sdk);
      if (ensured.ok) {
        const route = new DshSettingsStore(resolveDshHome(home)).defaultModel() ?? await lastDefault(stateDir) ?? SHIPPED_DEFAULT;
        return {
          adapter: new SdkDshAdapter({
            launch: () => resolveSdkLaunch(sdk),
            defaultRoute: route,
            bridgeServer: false,
          }),
        };
      }
      return {
        adapter: new DshAdapter({ command: headless.command, args: headless.args }),
        note: {
          zh: '这次用的是 headless 回退引擎，任务完成后一次性给出答复',
          en: 'the headless fallback engine is in use, so an answer arrives in one piece when the task is done',
        },
      };
    },
    extensions: () => Promise.resolve(
      readUserPlugins(resolveDshHome(home)).plugins.map(({ name, version, profile }) => `${name} ${version} (${profile})`),
    ),
  };
}

/** Where dsh finds its files, and the keys its configuration takes from the environment. */
export function serviceEnv(env: NodeJS.ProcessEnv): string[] {
  const usual = ['DEEPSEEK_API_KEY', 'DSH_HOME'];
  try {
    return [...usual, ...new DshSettingsStore(resolveDshHome(env.HOME ?? homedir(), env)).keyVariables()];
  } catch {
    // dsh reports a malformed settings file itself; the service can still be installed with the usual keys.
    return usual;
  }
}

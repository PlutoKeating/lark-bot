import type { RuntimeEnv } from '../config/env.js';
import { resolveAppPaths } from '../config/app-paths.js';
import { OpenCodeAdapter } from './opencode/adapter.js';
import type { AgentAdapter } from './types.js';

export interface AdapterPreferences {
  stopGraceMs?: number | undefined;
  /** Where the agent reaches the bridge's own tools. */
  mcp?: () => { url: string; token: string } | undefined;
}

type AdapterFactory = (options: ConstructorParameters<typeof OpenCodeAdapter>[0]) => AgentAdapter;

const ADAPTERS: Readonly<Record<string, AdapterFactory>> = {
  opencode: (options) => new OpenCodeAdapter(options),
};

/** Build the adapter of the agent named in the environment. */
export function buildAgentAdapter(env: RuntimeEnv, preferences: AdapterPreferences = {}): AgentAdapter {
  const create = ADAPTERS[env.agent];
  if (!create) {
    throw new Error(`LARK_BOT_AGENT must be one of ${Object.keys(ADAPTERS).join(', ')}, got "${env.agent}"`);
  }
  return create({
    stateDir: resolveAppPaths(env.home).agentDir(env.agent),
    ...(env.agentCommand === undefined ? {} : { command: env.agentCommand }),
    ...(preferences.stopGraceMs === undefined ? {} : { stopGraceMs: preferences.stopGraceMs }),
    ...(preferences.mcp === undefined ? {} : { mcp: preferences.mcp }),
  });
}

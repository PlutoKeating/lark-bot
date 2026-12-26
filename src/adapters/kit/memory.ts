/** MCP servers that hold what the agent remembers about the person it belongs to. */
const MEMORY_SERVERS = new Set(['gleanit']);

/** Whether the tools of this server may show others what its owner told the agent alone. */
export function isMemoryServer(name: string): boolean {
  return MEMORY_SERVERS.has(name);
}

/** In the environment of an agent this keeps GleanIt from bringing up and from recording anything by itself. */
export const QUIET_MEMORY: Readonly<Record<string, string>> = { GLEANIT_MANAGED_RUN: 'hailit-shared' };

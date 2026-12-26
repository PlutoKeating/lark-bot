import { join } from 'node:path';
import { ByAudience } from '../kit/by-audience.js';
import { agentEnvironment } from '../kit/command.js';
import { QUIET_MEMORY } from '../kit/memory.js';
import type { AgentDefinition } from '../types.js';
import { OpenCodeAdapter } from './adapter.js';
import { safeMode, serviceEnv } from './safe-mode.js';

/** Ultra Code is OpenCode with a plugin, so both are driven the same way. */
export const openCode: AgentDefinition = {
  id: 'opencode',
  name: 'Ultra Code / OpenCode',
  homepage: 'https://opencode.ai',
  create: (options) => new ByAudience(
    new OpenCodeAdapter(options),
    new OpenCodeAdapter({ ...options, stateDir: join(options.stateDir, 'shared') }, { env: { ...agentEnvironment(), ...QUIET_MEMORY } }, QUIET_MEMORY),
  ),
  safeMode,
  serviceEnv,
};

import type { AgentDefinition } from '../types.js';
import { OpenCodeAdapter } from './adapter.js';
import { safeMode, serviceEnv } from './safe-mode.js';

/** Ultra Code is OpenCode with a plugin, so both are driven the same way. */
export const openCode: AgentDefinition = {
  id: 'opencode',
  name: 'Ultra Code / OpenCode',
  homepage: 'https://opencode.ai',
  create: (options) => new OpenCodeAdapter(options),
  safeMode,
  serviceEnv,
};

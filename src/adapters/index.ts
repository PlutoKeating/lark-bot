import { claudeCode, codex } from './acp/index.js';
import { dsh } from './dsh/index.js';
import { openCode } from './opencode/index.js';
import type { AgentDefinition } from './types.js';

/** Every agent the bot can work with. A new one is a directory next to this file and an entry here. */
export const AGENTS: readonly AgentDefinition[] = [dsh, openCode, claudeCode, codex];

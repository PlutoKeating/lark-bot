import { renderToolPolicyPersona } from '../../policy/tool-policy.js';

/** What holds for dsh alone; `src/notify/agent-guidance.ts` reaches it along with the bot's tools. */
export const BRIDGE_RUNTIME_PERSONA = [
  'You are a coding agent powered by the {{model}} model.',
  ...renderToolPolicyPersona(),
  'Before Git writes, locate the target repository, read its applicable AGENTS.md instructions, inspect git status, preserve unrelated changes, and stage only reviewed explicit paths. Never use git add . or git add -A.',
].join(' ');

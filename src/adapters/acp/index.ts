import type { AgentDefinition } from '../types.js';
import { AcpAdapter, type AcpAgent } from './adapter.js';

function define(agent: AcpAgent): AgentDefinition {
  const { id, name, homepage } = agent;
  return { id, name, homepage, create: (options) => new AcpAdapter(agent, options) };
}

export const codex = define({
  id: 'codex',
  name: 'Codex',
  homepage: 'https://developers.openai.com/codex',
  command: 'codex',
  connector: { package: '@agentclientprotocol/codex-acp', version: '2.18.0', entry: 'dist/index.js' },
  commandVariable: 'CODEX_PATH',
  bypassMode: 'agent-full-access',
});

export const claudeCode = define({
  id: 'claude-code',
  name: 'Claude Code',
  homepage: 'https://claude.com/product/claude-code',
  command: 'claude',
  connector: { package: '@agentclientprotocol/claude-agent-acp', version: '0.119.2', entry: 'dist/index.js' },
  commandVariable: 'CLAUDE_CODE_EXECUTABLE',
  bypassMode: 'bypassPermissions',
  memoryTools: ['mcp__plugin_gleanit_gleanit', 'mcp__gleanit'],
});

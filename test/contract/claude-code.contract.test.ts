import { claudeCode } from '../../src/adapters/acp/index.js';
import { killConnector, useClaudeHome } from '../fixtures/acp-homes.js';
import { describeAgentContract } from './agent-contract.js';

const call = (tool: string, args: object): string => `CALL ${tool} ${JSON.stringify(args)} END`;

describeAgentContract('Claude Code', {
  definition: claudeCode,
  command: process.env.LARK_BOT_CLAUDE_CODE_COMMAND ?? 'claude',
  useHome: useClaudeHome,
  model: { provider: 'claude-code', model: 'sonnet' },
  otherModel: { provider: 'claude-code', model: 'opus' },
  contextWindow: 1_000_000,
  shellTool: 'bash',
  modelShell: { shellTool: 'Bash' },
  refusal: /User refused permission|doesn't want to|rejected/u,
  shell: (command) => call('Bash', { command, description: 'x' }),
  read: (path) => call('Read', { file_path: path }),
  question: (question, options) => call('AskUserQuestion', {
    questions: [{ question, header: 'Pick', multiSelect: false, options: options.map(([label, description]) => ({ label, description })) }],
  }),
  background: (command) => call('Agent', { subagent_type: 'general-purpose', description: 'd', prompt: `TASK ${command}` }),
  bridgeToolName: (name) => `mcp__lark__${name}`,
  bridgeTool: (name, args) => call(`mcp__lark__${name}`, args),
  credentials: /LARK_BOT_/u,
  kill: killConnector,
});

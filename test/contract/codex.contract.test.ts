import { codex } from '../../src/adapters/acp/index.js';
import { killConnector, useCodexHome } from '../fixtures/acp-homes.js';
import { describeAgentContract } from './agent-contract.js';

const call = (tool: string, args: object): string => `CALL ${tool} ${JSON.stringify(args)} END`;

describeAgentContract('Codex', {
  definition: codex,
  command: process.env.LARK_BOT_CODEX_COMMAND ?? 'codex',
  useHome: useCodexHome,
  model: { provider: 'codex', model: 'gpt-5.5' },
  otherModel: { provider: 'codex', model: 'gpt-5.6-sol' },
  contextWindow: 258_400,
  shellTool: 'bash',
  modelShell: { shellTool: 'exec_command', shellArgument: 'cmd' },
  // A refused call ends the turn, as in the terminal, and the model reads about it with the next message.
  refusal: /from-shell/u,
  shell: (command) => call('exec_command', { cmd: command }),
  read: (path) => call('exec_command', { cmd: `cat ${path}` }),
  question: (question, options) => call('message_user/request_user_input', {
    questions: [{ id: 'q', header: 'Pick', question, options: options.map(([label, description]) => ({ label, description })) }],
  }),
  background: (command) => call('multi_agent_v1/spawn_agent', { message: `TASK ${command}` })
    + ` THEN ${call('multi_agent_v1/wait_agent', { targets: ['AGENT_ID'], timeout_ms: 30_000 })}`,
  bridgeToolName: () => 'mcp__lark',
  bridgeTool: (name, args) => call(`mcp__lark/${name}`, args),
  credentials: /LARK_BOT_/u,
  kill: killConnector,
});

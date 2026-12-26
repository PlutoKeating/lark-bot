import type { OpenCodeAdapter } from '../../src/adapters/opencode/adapter.js';
import type { ByAudience } from '../../src/adapters/kit/by-audience.js';
import { openCode } from '../../src/adapters/opencode/index.js';
import { useOpenCodeHome } from '../fixtures/opencode-home.js';
import { describeAgentContract } from './agent-contract.js';

const call = (tool: string, args: object): string => `CALL ${tool} ${JSON.stringify(args)} END`;

describeAgentContract('OpenCode', {
  definition: openCode,
  command: process.env.LARK_BOT_OPENCODE_COMMAND ?? 'opencode',
  useHome: useOpenCodeHome,
  model: { provider: 'fake', model: 'fake' },
  otherModel: { provider: 'fake', model: 'other' },
  contextWindow: 200_000,
  shellTool: 'shell',
  shell: (command) => call('shell', { command, description: 'x' }),
  read: (path) => call('read', { path }),
  question: (question, options) => call('question', {
    questions: [{ question, header: 'Pick', options: options.map(([label, description]) => ({ label, description })) }],
  }),
  background: (command) => call('subagent', { agent: 'general', description: 'd', prompt: `TASK ${command}` }),
  bridgeToolName: (name) => `lark_${name}`,
  bridgeTool: (name, args) => call(`lark_${name}`, args),
  credentials: /OPENCODE_(SERVER_)?PASSWORD|Bearer |LARK_BOT_/u,
  kill: async (adapter) => {
    const { server } = await ((adapter as ByAudience)['own'] as OpenCodeAdapter)['connection']!;
    await server.stop();
  },
});

import { dsh } from '../../src/adapters/dsh/index.js';
import type { SdkDshAdapter } from '../../src/adapters/dsh/sdk-adapter.js';
import { useDshHome } from '../fixtures/dsh-home.js';
import { describeAgentContract } from './agent-contract.js';

const call = (tool: string, args: object): string => `CALL ${tool} ${JSON.stringify(args)} END`;

describeAgentContract('DeepSeek Harness', {
  definition: dsh,
  command: process.env.LARK_BOT_DSH_COMMAND ?? 'dsh',
  useHome: useDshHome,
  model: { provider: 'fake', model: 'fake' },
  otherModel: { provider: 'fake', model: 'other' },
  contextWindow: 200_000,
  shellTool: 'bash',
  refusal: /the user rejected tool/u,
  shell: (command) => call('bash', { command, description: 'x' }),
  read: (path) => call('read', { file_path: path }),
  question: (question, options) => call('ask_user_question', {
    questions: [{ id: 'q', question, options: options.map(([label, description]) => ({ label, description })) }],
  }),
  background: (command) => call('subagent', { description: 'd', prompt: `TASK ${command}` }),
  bridgeToolName: (name) => `lark_${name}`,
  bridgeTool: (name, args) => call(`lark_${name}`, args),
  credentials: /LARK_BOT_/u,
  kill: async (adapter) => {
    for (const runtime of (adapter as SdkDshAdapter)['runtimes'].values()) runtime['client']['child']!.kill('SIGKILL');
  },
});

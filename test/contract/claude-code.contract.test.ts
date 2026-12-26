import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { claudeCode } from '../../src/adapters/acp/index.js';
import { killConnector, useClaudeHome } from '../fixtures/acp-homes.js';
import { startFakeModel } from '../fixtures/fake-model.js';
import { collect } from '../fixtures/runs.js';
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

describe.runIf(process.env.LARK_BOT_E2E === '1')('Claude Code where others read along', () => {
  it('tells a memory of its owner to stay quiet, and only there', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-claude-'));
    const model = await startFakeModel({ shellTool: 'Bash' });
    await mkdir(join(root, 'a'));
    await useClaudeHome(root, model.url);
    const adapter = claudeCode.create({ command: process.env.LARK_BOT_CLAUDE_CODE_COMMAND ?? 'claude', stateDir: join(root, 'state') });
    const env = async (shared: boolean): Promise<string> => {
      await collect(adapter.run({
        runId: 'r', prompt: call('Bash', { command: 'env', description: 'x' }), cwd: join(root, 'a'), sessionId: undefined, model: undefined,
        images: undefined, stopGraceMs: undefined, shared, bypassPermissions: () => true,
      }));
      return model.seen.at(-1)!;
    };
    expect(await env(true)).toContain('GLEANIT_MANAGED_RUN=');
    expect(await env(false)).not.toContain('GLEANIT_MANAGED_RUN=');
    await adapter.dispose();
    await model.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }, 60_000);
});

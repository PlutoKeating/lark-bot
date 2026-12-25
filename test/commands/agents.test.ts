import { expect, it, vi } from 'vitest';
import { AgentChoices } from '../../src/agents/choices.js';
import { AgentHub } from '../../src/agents/hub.js';
import { handleAgent } from '../../src/commands/agents.js';
import type { CommandContext } from '../../src/commands/index.js';
import { agentStub } from '../fixtures/agent.js';

function setup({ admin = false } = {}) {
  const replies: string[] = [];
  const agents = new AgentHub(['one', 'two', 'three'].map((id) => ({
    id, name: `Agent ${id}`, homepage: `https://example.com/${id}`,
    create: () => agentStub({ checkAvailability: async () => ({ ok: id !== 'three', error: undefined, version: undefined }) }),
  })), new AgentChoices(':memory:'), () => ({ stateDir: '/nowhere' }));
  const ctx = {
    scope: 'chat', chatId: 'chat', messageId: 'm', agents, accessManager: { isAdmin: () => admin },
    channel: { sendMarkdown: vi.fn(async (_chat: string, text: string) => { replies.push(text); }) },
  } as unknown as CommandContext;
  return { agents, run: async (args: string) => { await handleAgent(args, ctx); return replies.at(-1)!; } };
}

it('switches one conversation and goes back to the default', async () => {
  const { agents, run } = setup();
  expect(await run('use two')).toContain('下一条消息起由 Agent two 来做');
  expect([agents.forScope('chat').id, agents.forScope('other').id]).toEqual(['two', 'one']);
  expect(await run('reset')).toContain('Agent one');
  expect(agents.forScope('chat').id).toBe('one');
});

it('says where to get an agent that is not installed and which ones exist', async () => {
  const { agents, run } = setup();
  expect(await run('use three')).toContain('https://example.com/three');
  expect(await run('use four')).toContain('`one`、`two`、`three`');
  expect(agents.forScope('chat').id).toBe('one');
});

it('lets only administrators set the default', async () => {
  const member = setup();
  expect(await member.run('default two')).toContain('仅管理员');
  expect(member.agents.default().id).toBe('one');
  const owner = setup({ admin: true });
  expect(await owner.run('default two')).toContain('默认由 Agent two 来做');
  expect(owner.agents.default().id).toBe('two');
});

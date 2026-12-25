import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AgentChoices } from '../../src/agents/choices.js';
import { AgentHub } from '../../src/agents/hub.js';
import { agentStub } from '../fixtures/agent.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'lark-bot-hub-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

async function start(installed: ReadonlySet<string>): Promise<AgentHub> {
  const choices = new AgentChoices(join(root, 'agents.json'));
  await choices.load();
  return new AgentHub(['one', 'two'].map((id) => ({
    id, name: id.toUpperCase(), homepage: `https://example.com/${id}`,
    create: () => agentStub({
      checkAvailability: async () => ({ ok: installed.has(id), error: undefined, version: undefined }),
      toolCallSession: (meta) => typeof meta[id] === 'string' ? meta[id] : undefined,
    }),
  })), choices, () => ({ stateDir: root }));
}

it('works with the first agent it finds and stays with it when another one is installed', async () => {
  const installed = new Set<string>();
  const hub = await start(installed);
  expect(await hub.ready('chat')).toBeUndefined();
  installed.add('two');
  expect((await hub.ready('chat'))?.id).toBe('two');
  installed.add('one');
  const later = await start(installed);
  expect((await later.ready('chat'))?.id).toBe('two');
  expect(later.several).toBe(true);
});

it('lets a topic follow its group until it gets an agent of its own', async () => {
  const hub = await start(new Set(['one', 'two']));
  await hub.check();
  await hub.choices.setAgent('group', 'two');
  expect([hub.forScope('group:topic').id, hub.forScope('elsewhere').id]).toEqual(['two', 'one']);
  await hub.choices.setAgent('group:topic', 'one');
  expect([hub.forScope('group:topic').id, hub.forScope('group').id]).toEqual(['one', 'two']);
  await hub.choices.clearAgent('group:topic');
  expect(hub.forScope('group:topic').id).toBe('two');
});

it('keeps the models of each agent apart and remembers them', async () => {
  const [one, two] = (await start(new Set())).all;
  await one!.models.set('chat', 'a/fast');
  await one!.models.setDefault('a/strong');
  expect([two!.models.get('chat'), two!.models.default()]).toEqual([undefined, undefined]);
  const again = (await start(new Set())).find('one')!;
  expect([again.models.get('chat'), again.models.default()]).toEqual(['a/fast', 'a/strong']);
});

it('finds the conversation of a tool call whichever agent made it', async () => {
  const hub = await start(new Set());
  expect([hub.toolCallSession({ two: 's2' }), hub.toolCallSession({ one: 's1' }), hub.toolCallSession({})]).toEqual(['s2', 's1', undefined]);
});

import { randomUUID } from 'node:crypto';
import { AgentChoices } from '../../src/agents/choices.js';
import { AgentHub, type Agent } from '../../src/agents/hub.js';
import type { AgentAdapter, AgentRun, ModelListing } from '../../src/adapters/types.js';

/** What the agent of a test offers when it does not say otherwise. */
export const LISTING: ModelListing = {
  providers: [
    { id: 'alpha', displayName: 'Alpha', models: [{ id: 'fast' }, { id: 'strong' }] },
    { id: 'gateway', displayName: 'Gateway', models: [{ id: 'model-a' }] },
  ],
  default: { provider: 'alpha', model: 'fast' },
};

/** An agent that is installed and never asked to run; replace what a test looks at. */
export function agentStub(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    newSessionId: () => `session-${randomUUID()}`,
    toolCallSession: () => undefined,
    checkAvailability: async () => ({ ok: true, error: undefined, version: 'test' }),
    run: (): AgentRun => { throw new Error('this agent is not expected to run'); },
    listModels: async () => LISTING,
    canResume: () => true,
    onFollowUp: () => {},
    refreshPermissions: async () => {},
    selectModel: async () => false,
    dispose: async () => {},
    ...overrides,
  };
}

/** A bot with exactly this agent, called `test`. */
export function hubOf(adapter: AgentAdapter = agentStub()): AgentHub {
  return new AgentHub(
    [{ id: 'test', name: 'Test Agent', homepage: 'https://example.com/test-agent', create: () => adapter }],
    new AgentChoices(':memory:'),
    () => ({ stateDir: '/nowhere' }),
  );
}

/** The part of a command context that says who does the work. */
export function withAgent(adapter?: AgentAdapter): { agents: AgentHub; agent: Agent } {
  const agents = hubOf(adapter);
  return { agents, agent: agents.default() };
}

export function agentOf(adapter?: AgentAdapter): Agent {
  return hubOf(adapter).default();
}

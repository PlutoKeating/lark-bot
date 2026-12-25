import { randomUUID } from 'node:crypto';
import { AgentChoices } from '../../src/agents/choices.js';
import { AgentHub, type Agent } from '../../src/agents/hub.js';
import type { AgentAdapter, AgentProvider, AgentRun } from '../../src/adapters/types.js';

export const PROVIDERS: AgentProvider[] = [
  { id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast' }, { id: 'strong', name: 'Strong' }] },
  { id: 'gateway', name: 'Gateway', models: [{ id: 'model-a', name: 'Model A' }] },
];

/** An agent that is installed and never asked to run; replace what a test looks at. */
export function agentStub(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    newSessionId: () => `session-${randomUUID()}`,
    toolCallSession: () => undefined,
    checkAvailability: async () => ({ ok: true, error: undefined, version: 'test' }),
    run: (): AgentRun => { throw new Error('this agent is not expected to run'); },
    listProviders: async () => PROVIDERS,
    canResume: () => true,
    onFollowUp: () => {},
    refreshPermissions: async () => {},
    selectModel: async () => false,
    dispose: async () => {},
    defaultModel: async () => ({ provider: 'alpha', model: 'fast' }),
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

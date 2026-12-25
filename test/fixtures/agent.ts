import { randomUUID } from 'node:crypto';
import { ModelDirectory } from '../../src/agents/models.js';
import type { AgentAdapter, AgentModelRoute, AgentProvider, AgentRun } from '../../src/adapters/types.js';

export const PROVIDERS: AgentProvider[] = [
  { id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast' }, { id: 'strong', name: 'Strong' }] },
  { id: 'gateway', name: 'Gateway', models: [{ id: 'model-a', name: 'Model A' }] },
];

/** An agent that is installed and never asked to run; replace what a test looks at. */
export function agentStub(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    id: 'test',
    displayName: 'Test Agent',
    newSessionId: () => `session-${randomUUID()}`,
    toolCallSession: () => undefined,
    isAvailable: async () => true,
    checkAvailability: async () => ({ ok: true, error: undefined, version: 'test' }),
    run: (): AgentRun => { throw new Error('this agent is not expected to run'); },
    listProviders: async () => PROVIDERS,
    defaultModel: async () => ({ provider: 'alpha', model: 'fast' }),
    ...overrides,
  };
}

export function modelsOf(providers: AgentProvider[] = PROVIDERS, defaultRoute?: AgentModelRoute): ModelDirectory {
  return new ModelDirectory({ listProviders: async () => providers, defaultModel: async () => defaultRoute });
}

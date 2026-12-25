import { randomUUID } from 'node:crypto';
import { AgentChoices } from '../../src/agents/choices.js';
import { AgentHub, type Agent } from '../../src/agents/hub.js';
import type { AgentAdapter, AgentModelRoute, AgentRun, ProviderManager, ProviderSummary } from '../../src/adapters/types.js';

export const PROVIDERS: ProviderSummary[] = [
  { id: 'alpha', displayName: 'Alpha', models: [{ id: 'fast' }, { id: 'strong' }], managed: true },
  { id: 'gateway', displayName: 'Gateway', models: [{ id: 'model-a' }], managed: true },
];

/** Providers that only offer models; nothing about them can be changed. */
export function providersStub(providers: ProviderSummary[] = PROVIDERS, initial?: AgentModelRoute): ProviderManager {
  let chosen = initial ?? { provider: providers[0]!.id, model: providers[0]!.models[0]!.id };
  const route = async (selection: string): Promise<AgentModelRoute | undefined> => {
    for (const { id, models } of providers) {
      for (const model of models) if ([model.id, `${id}/${model.id}`].includes(selection)) return { provider: id, model: model.id };
    }
    return undefined;
  };
  const fixed = async (): Promise<never> => { throw new Error('the providers of this test cannot be changed'); };
  return {
    protocols: ['openai-completions'],
    listProviders: async () => providers,
    availableProviders: async () => [],
    writtenModels: async () => new Map(),
    providerName: (id) => providers.find((provider) => provider.id === id)?.displayName ?? id,
    normalizeAddress: (url) => url,
    newProviderId: () => 'new',
    connectProvider: fixed,
    upsertProvider: fixed,
    editableFields: () => [],
    removesKey: () => true,
    removeProvider: fixed,
    addModel: fixed,
    removeModel: fixed,
    resolveModelRoute: route,
    useModel: route,
    routeOf: route,
    resolveRuntimeModelRoute: route,
    defaultModelSelection: async () => chosen,
    setDefaultModel: async (selection) => { chosen = (await route(selection))!; return chosen; },
    credentialNameFor: (id) => id,
    validateCredentialRef: () => {},
    listCredentialRefs: async () => [],
    hasCredential: async () => true,
    setCredential: fixed,
    removeCredential: fixed,
  };
}

/** An agent that is installed and never asked to run; replace what a test looks at. */
export function agentStub(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    newSessionId: () => `session-${randomUUID()}`,
    toolCallSession: () => undefined,
    checkAvailability: async () => ({ ok: true, error: undefined, version: 'test' }),
    run: (): AgentRun => { throw new Error('this agent is not expected to run'); },
    providers: providersStub(),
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

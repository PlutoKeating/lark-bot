import type { AgentAdapter, AgentModelRoute, AgentProvider } from '../adapters/types.js';

/** What the agent can run on: lists its models and turns what people type into a route. */
export class ModelDirectory {
  constructor(private readonly agent: Pick<AgentAdapter, 'listProviders' | 'defaultModel'>) {}

  providers(): Promise<AgentProvider[]> {
    return this.agent.listProviders();
  }

  /** The model the agent uses when none was chosen here. */
  defaultRoute(): Promise<AgentModelRoute | undefined> {
    return this.agent.defaultModel();
  }

  /** The newest model of a provider. */
  async newestOf(provider: string): Promise<AgentModelRoute | undefined> {
    const model = (await this.providers()).find(({ id }) => id === provider)?.models[0];
    return model && { provider, model: model.id };
  }

  /** `provider/model`, or a model name alone: the agent's default provider wins when several offer it. */
  async resolve(selection: string): Promise<AgentModelRoute | undefined> {
    const wanted = selection.trim();
    const providers = await this.providers();
    for (const { id, models } of providers) {
      const model = models.find((candidate) => `${id}/${candidate.id}` === wanted);
      if (model) return { provider: id, model: model.id };
    }
    const offering = providers.filter(({ models }) => models.some(({ id }) => id === wanted));
    if (offering.length === 0) return undefined;
    const preferred = offering.length > 1 ? (await this.defaultRoute())?.provider : undefined;
    const provider = offering.find(({ id }) => id === preferred) ?? offering[0]!;
    return { provider: provider.id, model: wanted };
  }

  /** The names people know a route by. */
  async names({ provider, model }: AgentModelRoute): Promise<{ provider: string; model: string }> {
    const found = (await this.providers()).find(({ id }) => id === provider);
    return {
      provider: found?.name ?? provider,
      model: found?.models.find(({ id }) => id === model)?.name ?? model,
    };
  }
}

export function routeText({ provider, model }: AgentModelRoute): string {
  return `${provider}/${model}`;
}

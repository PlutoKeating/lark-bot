import { inspectAgentModels } from 'acpx/runtime';
import type { AgentModelRoute, OfferedModel, ProviderManager, ProviderSummary } from '../types.js';

/** What the agent offers with the sign-in people already have. Accounts and keys stay the agent's own business. */
export class AcpProviders implements ProviderManager {
  readonly protocols = [];
  private offered: Promise<{ models: OfferedModel[]; current: string | undefined }> | undefined;
  private chosen: string | undefined;

  constructor(
    private readonly agent: { id: string; name: string },
    private readonly launch: () => Promise<{ argv: string[]; env: Record<string, string> }>,
    private readonly directory: string,
  ) {}

  async listProviders({ refresh = false } = {}): Promise<ProviderSummary[]> {
    const { models } = await this.load(refresh);
    return [{ id: this.agent.id, displayName: this.agent.name, models, managed: false }];
  }

  async resolveModelRoute(selection: string): Promise<AgentModelRoute | undefined> {
    const model = this.modelOf(selection);
    return (await this.load()).models.some(({ id }) => id === model) ? { provider: this.agent.id, model } : undefined;
  }

  useModel(selection: string): Promise<AgentModelRoute | undefined> {
    return this.resolveModelRoute(selection);
  }

  async routeOf(selection: string): Promise<AgentModelRoute> {
    return { provider: this.agent.id, model: this.modelOf(selection) };
  }

  resolveRuntimeModelRoute(selection: string): Promise<AgentModelRoute> {
    return this.routeOf(selection);
  }

  async defaultModelSelection(): Promise<AgentModelRoute | undefined> {
    const model = this.chosen ?? (await this.load()).current;
    return model === undefined ? undefined : { provider: this.agent.id, model };
  }

  async setDefaultModel(selection: string): Promise<AgentModelRoute> {
    const route = await this.resolveModelRoute(selection);
    if (route === undefined) throw new Error(`${this.agent.name} 没有这个模型 / has no such model: ${selection}`);
    this.chosen = route.model;
    return route;
  }

  providerName(): string { return this.agent.name; }
  async availableProviders(): Promise<[]> { return []; }
  async writtenModels(): Promise<Map<string, string[]>> { return new Map(); }
  async listCredentialRefs(): Promise<string[]> { return []; }
  async hasCredential(): Promise<boolean> { return false; }
  editableFields(): [] { return []; }
  removesKey(): boolean { return false; }
  credentialNameFor(provider: string): string { return provider; }
  normalizeAddress(): never { throw this.ownBusiness(); }
  newProviderId(): never { throw this.ownBusiness(); }
  validateCredentialRef(): never { throw this.ownBusiness(); }
  async connectProvider(): Promise<never> { throw this.ownBusiness(); }
  async upsertProvider(): Promise<never> { throw this.ownBusiness(); }
  async removeProvider(): Promise<never> { throw this.ownBusiness(); }
  async addModel(): Promise<never> { throw this.ownBusiness(); }
  async removeModel(): Promise<never> { throw this.ownBusiness(); }
  async setCredential(): Promise<never> { throw this.ownBusiness(); }
  async removeCredential(): Promise<never> { throw this.ownBusiness(); }

  private ownBusiness(): Error {
    return new Error(`账号和服务商请在 ${this.agent.name} 里设置 / Accounts and providers are set up in ${this.agent.name} itself`);
  }

  private modelOf(selection: string): string {
    const prefix = `${this.agent.id}/`;
    return selection.startsWith(prefix) ? selection.slice(prefix.length) : selection;
  }

  private load(refresh = false): NonNullable<typeof this.offered> {
    if (refresh) this.offered = undefined;
    this.offered ??= this.ask().catch((error: unknown) => {
      this.offered = undefined;
      throw error;
    });
    return this.offered;
  }

  private async ask(): Promise<{ models: OfferedModel[]; current: string | undefined }> {
    const { argv, env } = await this.launch();
    const found = await inspectAgentModels({ agentCommand: argv, cwd: this.directory, agentProcessEnv: env });
    return {
      models: found?.availableModels?.map(({ modelId, name }) => ({ id: modelId, name }))
        ?? found?.availableModelIds.map((id) => ({ id })) ?? [],
      current: found?.currentModelId,
    };
  }
}

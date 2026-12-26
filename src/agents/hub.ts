import type { AgentAdapter, AgentAdapterOptions, AgentAvailability, AgentDefinition, FollowUpRun } from '../adapters/types.js';
import type { AgentChoices, ModelChoices } from './choices.js';
import { ModelCatalog } from './models.js';

/** One agent as the rest of the bot sees it. */
export interface Agent {
  readonly id: string;
  readonly name: string;
  readonly homepage: string;
  readonly adapter: AgentAdapter;
  /** The models it offers. */
  readonly catalog: ModelCatalog;
  /** The models people chose for it. */
  readonly models: ModelChoices;
}

export interface AgentStatus extends AgentAvailability {
  agent: Agent;
}

/** All agents behind one bot. Each conversation works with one of them; an agent starts when it is first needed. */
export class AgentHub {
  readonly all: readonly Agent[];
  /** What the last look for the agents on this computer found. */
  found: readonly AgentStatus[] = [];

  constructor(
    definitions: readonly AgentDefinition[],
    readonly choices: AgentChoices,
    optionsFor: (id: string) => AgentAdapterOptions,
  ) {
    this.all = definitions.map((definition) => {
      const { id, name, homepage } = definition;
      const adapter = definition.create(optionsFor(id));
      return { id, name, homepage, adapter, catalog: new ModelCatalog(() => adapter.listModels()), models: choices.models(id) };
    });
  }

  /** Look for the agents on this computer again. */
  async check(): Promise<AgentStatus[]> {
    const found = await Promise.all(this.all.map(async (agent) => ({ agent, ...await agent.adapter.checkAvailability() })));
    this.found = found;
    // Remembered, so that installing another agent later does not move every conversation to it.
    const first = found.find(({ ok }) => ok);
    if (first && this.choices.defaultAgent() === undefined) await this.choices.setDefaultAgent(first.agent.id);
    return found;
  }

  /** With only one agent installed there is no need to say which one works. */
  get several(): boolean {
    return this.found.filter(({ ok }) => ok).length > 1;
  }

  private installed(agent: Agent): boolean {
    return this.found.some((status) => status.ok && status.agent === agent);
  }

  /** Works wherever no other agent was chosen: what an admin set, or the first one that was found installed. */
  default(): Agent {
    return this.find(this.choices.defaultAgent()) ?? this.all[0]!;
  }

  forScope(scope: string): Agent {
    return this.find(this.choices.agent(scope)) ?? this.default();
  }

  /** The agent for a conversation if it can work; someone may have installed it since the last look. */
  async ready(scope: string): Promise<Agent | undefined> {
    if (!this.installed(this.forScope(scope))) await this.check();
    const agent = this.forScope(scope);
    return this.installed(agent) ? agent : undefined;
  }

  find(id: string | undefined): Agent | undefined {
    return this.all.find((agent) => agent.id === id);
  }

  /** The conversation a tool call belongs to; agents mark their calls each in their own way. */
  toolCallSession(meta: Record<string, unknown>): string | undefined {
    for (const { adapter } of this.all) {
      const session = adapter.toolCallSession(meta);
      if (session !== undefined) return session;
    }
    return undefined;
  }

  onFollowUp(listener: (agent: Agent, followUp: FollowUpRun) => void): void {
    for (const agent of this.all) agent.adapter.onFollowUp((followUp) => listener(agent, followUp));
  }

  async refreshPermissions(): Promise<void> {
    await Promise.all(this.all.map(({ adapter }) => adapter.refreshPermissions()));
  }

  async pauseGoals(belongs: (sessionId: string) => boolean): Promise<number> {
    const paused = await Promise.all(this.all.map(async ({ adapter }) => await adapter.pauseGoals?.(belongs) ?? 0));
    return paused.reduce((sum, count) => sum + count, 0);
  }

  async dispose(): Promise<void> {
    await Promise.all(this.all.map(({ adapter }) => adapter.dispose()));
  }
}

import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';

interface AgentModels {
  /** `provider/model` where nothing was chosen in the conversation. */
  default?: string;
  scopes: Record<string, string>;
}

interface ChoiceData {
  default?: string;
  scopes: Record<string, string>;
  models: Record<string, AgentModels>;
}

/** The models chosen for one agent: another agent has other ones, so they are kept apart. */
export interface ModelChoices {
  get(scope: string): string | undefined;
  set(scope: string, model: string): Promise<void>;
  clear(scope: string): Promise<void>;
  default(): string | undefined;
  setDefault(model: string): Promise<void>;
}

/** What people chose in the chat: which agent works where, and which model each agent uses. */
export class AgentChoices {
  private data: ChoiceData = { scopes: {}, models: {} };
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    try {
      this.data = JSON.parse(await readFile(this.path, 'utf8')) as ChoiceData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /** The agent chosen here. Topics and members of a group follow the group until they get their own. */
  agent(scope: string): string | undefined {
    return this.data.scopes[scope] ?? this.data.scopes[scope.split(':', 1)[0]!];
  }

  /** Whether this scope has an agent of its own instead of following the group or the default. */
  hasOwnAgent(scope: string): boolean {
    return this.data.scopes[scope] !== undefined;
  }

  setAgent(scope: string, agent: string): Promise<void> {
    this.data.scopes[scope] = agent;
    return this.save();
  }

  /** Follow the group again, or the default in the group itself. */
  clearAgent(scope: string): Promise<void> {
    delete this.data.scopes[scope];
    return this.save();
  }

  defaultAgent(): string | undefined {
    return this.data.default;
  }

  setDefaultAgent(agent: string): Promise<void> {
    this.data.default = agent;
    return this.save();
  }

  models(agent: string): ModelChoices {
    const chosen = (): AgentModels => this.data.models[agent] ??= { scopes: {} };
    return {
      get: (scope) => chosen().scopes[scope],
      set: (scope, model) => {
        chosen().scopes[scope] = model;
        return this.save();
      },
      clear: (scope) => {
        delete chosen().scopes[scope];
        return this.save();
      },
      default: () => chosen().default,
      setDefault: (model) => {
        chosen().default = model;
        return this.save();
      },
    };
  }

  private save(): Promise<void> {
    if (this.path === ':memory:') return Promise.resolve();
    const saved = this.saving.then(() => writeFileAtomic(this.path, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 }));
    this.saving = saved.catch(() => undefined);
    return saved;
  }
}

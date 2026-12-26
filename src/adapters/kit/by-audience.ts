import type { AgentAdapter, AgentRunOptions } from '../types.js';

/**
 * An agent that reads its environment once, when it starts, and then serves every conversation. What it knows
 * about its owner stays out of conversations others read only if those have a process of their own.
 */
export class ByAudience implements AgentAdapter {
  constructor(private readonly own: AgentAdapter, private readonly shared: AgentAdapter) {}

  private get both(): [AgentAdapter, AgentAdapter] {
    return [this.own, this.shared];
  }

  private of({ shared }: AgentRunOptions): AgentAdapter {
    return shared === true ? this.shared : this.own;
  }

  checkAvailability: AgentAdapter['checkAvailability'] = () => this.own.checkAvailability();
  newSessionId: AgentAdapter['newSessionId'] = () => this.own.newSessionId();
  listModels: AgentAdapter['listModels'] = () => this.own.listModels();
  run: AgentAdapter['run'] = (options) => this.of(options).run(options);
  nativeCommand: NonNullable<AgentAdapter['nativeCommand']> = (options, line, fresh) => this.of(options).nativeCommand!(options, line, fresh);
  canResume: AgentAdapter['canResume'] = (id) => this.both.every((agent) => agent.canResume(id));

  /** Each knows only the subagents of its own conversations and returns any other id as it is. */
  toolCallSession: AgentAdapter['toolCallSession'] = (meta) => {
    const [own, shared] = this.both.map((agent) => agent.toolCallSession(meta));
    const [plain] = Object.values(meta).filter((value) => value === own);
    return plain === undefined ? own : shared;
  };

  onFollowUp: AgentAdapter['onFollowUp'] = (listener) => { for (const agent of this.both) agent.onFollowUp(listener); };
  refreshPermissions: AgentAdapter['refreshPermissions'] = async () => { await Promise.all(this.both.map((agent) => agent.refreshPermissions())); };
  selectModel: AgentAdapter['selectModel'] = async (id, route) => (await Promise.all(this.both.map((agent) => agent.selectModel(id, route)))).includes(true);
  dispose: AgentAdapter['dispose'] = async () => { await Promise.all(this.both.map((agent) => agent.dispose())); };
}

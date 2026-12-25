import type { AgentEvent, AgentRun } from '../../src/adapters/types.js';

/** Everything a run reports until it ends. */
export async function collect(run: AgentRun, onEvent?: (event: AgentEvent) => void): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) {
    events.push(event);
    onEvent?.(event);
  }
  return events;
}

export function sessionOf(events: readonly AgentEvent[]): string {
  const system = events.find((event) => event.type === 'system');
  return system?.type === 'system' ? system.sessionId! : '';
}

export function textOf(events: readonly AgentEvent[]): string {
  return events.flatMap((event) => event.type === 'text' ? [event.delta] : []).join('');
}

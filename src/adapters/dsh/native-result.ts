import type { GoalStatus, NativeCommandResult } from '../types.js';

/** dsh answers its commands in English prose; the layout below is its goal summary. */
const GOAL_VIEW = /\nStatus: (\w+)\n(?:Blocker: ([^\n]*)\n)?Objective: ([\s\S]*)\nRounds: (\d+)\/(\d+)\nActivation: (\w+)/u;

/** What a command of dsh did, for people who do not read its prose. */
export function nativeResult(line: string, kind: NativeCommandResult['kind'], text: string): NativeCommandResult {
  const command = line.split(' ', 1)[0];
  if (command === '/compact' && kind === 'success') {
    return { kind, text, compactedTokens: Number(/~(\d+) tokens/u.exec(text)?.[1] ?? 0) };
  }
  if (command === '/goal') {
    const goal = goalOf(text);
    if (goal !== undefined) return { kind, text, goal };
  }
  return { kind, text };
}

function goalOf(text: string): NativeCommandResult['goal'] {
  const view = GOAL_VIEW.exec(text);
  if (view) {
    const [, phase, blocker, objective = '', rounds, maxRounds, activation] = view;
    return {
      objective,
      phase: phase as GoalStatus['phase'],
      rounds: Number(rounds),
      maxRounds: Number(maxRounds),
      ...(blocker ? { blocker } : {}),
      armed: activation === 'armed',
    };
  }
  if (text === 'Goal cleared.') return 'cleared';
  if (text.startsWith('A goal is already')) return 'exists';
  return text.startsWith('No goal') ? 'none' : undefined;
}

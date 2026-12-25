import { expect, it } from 'vitest';
import { nativeResult } from '../../../src/adapters/dsh/native-result.js';

it('reads what dsh says about a compaction and a goal', () => {
  const goal = (text: string) => nativeResult('/goal ship', 'success', text).goal;
  expect(nativeResult('/compact', 'success', 'Compacted 12 history items (~3400 tokens).').compactedTokens).toBe(3400);
  expect(nativeResult('/compact', 'success', 'Nothing to compact.').compactedTokens).toBe(0);
  expect(nativeResult('/compact', 'error', 'busy')).toEqual({ kind: 'error', text: 'busy' });
  expect(goal('Goal created\nStatus: active\nObjective: ship\nit\nRounds: 0/50\nActivation: armed\n\nCommands: /goal pause'))
    .toEqual({ objective: 'ship\nit', phase: 'active', rounds: 0, maxRounds: 50, armed: true });
  expect(goal('Goal\nStatus: blocked\nBlocker: no key\nObjective: ship\nRounds: 3/50\nActivation: idle'))
    .toEqual({ objective: 'ship', phase: 'blocked', blocker: 'no key', rounds: 3, maxRounds: 50, armed: false });
  expect(goal('Goal cleared.')).toBe('cleared');
  expect(goal('A goal is already active.')).toBe('exists');
  expect(goal('No goal is set.')).toBe('none');
});

import type { Context } from '@deepseek-ai/cordis';
import type { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';
import { describe, expect, it, vi } from 'vitest';
import { answerApprovals } from '../../../src/adapters/dsh/approval-answerer.js';
import { LARK_APPROVAL } from '../../../src/adapters/dsh/sdk-extension.js';
import type { ApprovalDecision } from '../../../src/adapters/types.js';

type Next = () => Promise<unknown>;

/** dsh with the bot at the other end of the wire, which gives the same answer every time. */
function setup(answer: () => Promise<ApprovalDecision>, { bypassed = false, subagent = false } = {}) {
  const listeners = new Map<string, (subject: object, next?: Next) => Promise<unknown>>();
  const request = vi.fn(answer);
  answerApprovals(
    { on: (event: string, listener: never) => listeners.set(event, listener) } as unknown as Context,
    { request } as unknown as JsonRpcLineTransport,
    { isBypassed: () => bypassed, isSubagent: () => subagent },
  );
  const agent = { session: { id: 's' } };
  const { signal } = new AbortController();
  return {
    agent,
    signal,
    request,
    call: (execution: object, next: Next = async () => ({ kind: 'allow' })) =>
      listeners.get('tools/pre-execute')!({ agent, callId: 'call-1', signal, ...execution }, next),
    ended: () => listeners.get('tools/result')!({ callId: 'call-1' }),
    dshAsks: (question: object) => listeners.get('approval/request')!({ agent, signal, ...question }, async () => 'unavailable'),
  };
}

const allow = async (): Promise<ApprovalDecision> => ({ outcome: 'allowed-once' });
const denial = 'not allowed here';

describe('approval answerer', () => {
  it('hands on what dsh itself asks', async () => {
    const { dshAsks, request, signal } = setup(allow);
    expect(await dshAsks({ toolName: 'bash', callId: 'call-1', reason: 'Run the requested test suite' })).toBe('allowed-once');
    expect(request).toHaveBeenCalledWith(LARK_APPROVAL, {
      sessionId: 's', toolName: 'bash', callId: 'call-1', reason: 'Run the requested test suite',
    }, signal);
  });

  it('returns rejected as a normal decision and fails closed when the bot is gone', async () => {
    expect(await setup(async () => ({ outcome: 'rejected', denial })).dshAsks({ toolName: 'write' })).toBe('rejected');
    const gone = setup(() => Promise.reject(new Error('closed')));
    expect(await gone.dshAsks({ toolName: 'write' })).toBe('unavailable');
  });

  it('lets dsh run whatever it does not ask about', async () => {
    const { call, request } = setup(async () => ({ outcome: 'rejected', denial }));
    for (const [name, args] of [
      ['bash', { command: 'rm file', description: 'Remove generated file' }],
      ['mcp__github__create_issue', {}],
    ] as const) expect(await call({ name, arguments: args })).toEqual({ kind: 'allow' });
    expect(await call({ name: 'bash', arguments: {} }, async () => ({ kind: 'ask' }))).toEqual({ kind: 'ask' });
    expect(request).not.toHaveBeenCalled();
  });

  it('shows the arguments of the call dsh asks about, until the call is over', async () => {
    const { call, dshAsks, ended, request, signal } = setup(allow);
    const args = { command: 'npm publish' };
    await call({ name: 'bash', arguments: args });
    await dshAsks({ toolName: 'bash', callId: 'call-1' });
    expect(request).toHaveBeenLastCalledWith(LARK_APPROVAL, { sessionId: 's', toolName: 'bash', callId: 'call-1', toolInput: args }, signal);
    await ended();
    await dshAsks({ toolName: 'bash', callId: 'call-1' });
    expect(request).toHaveBeenLastCalledWith(LARK_APPROVAL, { sessionId: 's', toolName: 'bash', callId: 'call-1' }, signal);
  });

  it('announces a call to the memory of the agent, and tells the model why it was refused', async () => {
    const { call, request, signal } = setup(async () => ({ outcome: 'rejected', denial }));
    expect(await call({ name: 'mcp__gleanit__recall', arguments: {} })).toEqual({ kind: 'deny', reason: denial });
    expect(request).toHaveBeenCalledWith(LARK_APPROVAL, {
      sessionId: 's', toolName: 'mcp__gleanit__recall', callId: 'call-1', toolInput: {}, personal: true,
    }, signal);
  });

  it('asks for a subagent what dsh would refuse it without asking', async () => {
    const wants: Next = async () => ({ kind: 'ask', reason: 'a plugin wants to know' });
    const { call, request, signal } = setup(allow, { subagent: true });
    expect(await call({ name: 'bash', arguments: {} }, wants)).toEqual({ kind: 'allow' });
    expect(request).toHaveBeenCalledWith(LARK_APPROVAL, {
      sessionId: 's', toolName: 'bash', callId: 'call-1', toolInput: {}, reason: 'a plugin wants to know',
    }, signal);
    const refusing = setup(async () => ({ outcome: 'rejected', denial }), { subagent: true });
    expect(await refusing.call({ name: 'bash', arguments: {} }, wants)).toEqual({ kind: 'deny', reason: denial });
  });

  it('does not ask or announce anything while permissions are bypassed', async () => {
    const { call, request } = setup(allow, { bypassed: true });
    expect(await call({ name: 'mcp__gleanit__recall', arguments: {} })).toEqual({ kind: 'allow' });
    expect(await call({ name: 'bash', arguments: {} }, async () => ({ kind: 'ask' }))).toEqual({ kind: 'allow' });
    expect(request).not.toHaveBeenCalled();
  });
});

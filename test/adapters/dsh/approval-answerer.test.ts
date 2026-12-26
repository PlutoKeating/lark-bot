import type { Context } from '@deepseek-ai/cordis';
import type { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';
import { describe, expect, it, vi } from 'vitest';
import { answerApprovals } from '../../../src/adapters/dsh/approval-answerer.js';
import { LARK_APPROVAL } from '../../../src/adapters/dsh/sdk-extension.js';
import type { ApprovalDecision } from '../../../src/adapters/types.js';

type Next = () => Promise<unknown>;

/** dsh with the bot at the other end of the wire, which gives the same answer every time. */
function setup(answer: () => Promise<ApprovalDecision>, bypassed = false) {
  const listeners = new Map<string, (subject: object, next: Next) => Promise<unknown>>();
  const request = vi.fn(answer);
  answerApprovals(
    { on: (event: string, listener: never) => listeners.set(event, listener) } as unknown as Context,
    { request } as unknown as JsonRpcLineTransport,
    () => bypassed,
  );
  const agent = { session: { id: 's' } };
  const { signal } = new AbortController();
  return {
    agent,
    signal,
    request,
    call: (execution: object, next: Next = async () => ({ kind: 'allow' })) =>
      listeners.get('tools/pre-execute')!({ agent, callId: 'call-1', signal, ...execution }, next),
    dshAsks: (question: object) => listeners.get('approval/request')!({ agent, signal, ...question }, async () => 'unavailable'),
  };
}

const allow = async (): Promise<ApprovalDecision> => ({ outcome: 'allowed-once' });
const denial = { layer: 'permission-policy', reason: 'scope policy is deny', toChange: 'run /permission ask' } as const;

describe('approval answerer', () => {
  it('hands on what dsh itself asks, without a risk', async () => {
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
    expect(await gone.call({ name: 'write', arguments: {} })).toMatchObject({
      kind: 'deny', reason: expect.stringContaining('did not receive approval (unavailable)'),
    });
  });

  it('asks before every tool, says how risky it is, and tells the model why it was refused', async () => {
    const { call, request, signal } = setup(async () => ({ outcome: 'rejected', denial }));
    const next = vi.fn(async () => ({ kind: 'allow' }));
    for (const [name, args, risk] of [
      ['bash', { command: 'rm file', description: 'Remove generated file' }, 'high'],
      ['bash', { command: 'git status --short' }, 'low'],
      ['read', { file_path: 'a.ts' }, 'low'],
    ] as const) {
      expect(await call({ name, arguments: args }, next)).toMatchObject({
        kind: 'deny', reason: expect.stringContaining('[policy-denial layer=permission-policy]'),
      });
      expect(request).toHaveBeenLastCalledWith(LARK_APPROVAL, { sessionId: 's', toolName: name, callId: 'call-1', toolInput: args, risk }, signal);
    }
    expect(next).not.toHaveBeenCalled();
  });

  it('leaves it to a person what the tool of an MCP server does', async () => {
    const { call, request, signal } = setup(allow);
    await call({ name: 'mcp__github__create_issue', arguments: {} });
    expect(request).toHaveBeenCalledWith(LARK_APPROVAL, { sessionId: 's', toolName: 'mcp__github__create_issue', callId: 'call-1', toolInput: {} }, signal);
    await call({ name: 'mcp__gleanit__recall', arguments: {} });
    expect(request).toHaveBeenLastCalledWith(LARK_APPROVAL, expect.objectContaining({ toolName: 'mcp__gleanit__recall', risk: 'personal' }), signal);
  });

  it('believes how a tool presents its call', async () => {
    const { call, request, signal } = setup(allow);
    await call({ name: 'tidy', arguments: {}, definition: { presentCall: () => ({ card: 'diff' }) } });
    expect(request).toHaveBeenCalledWith(LARK_APPROVAL, expect.objectContaining({ toolName: 'tidy', risk: 'high' }), signal);
  });

  it('does not ask while permissions are bypassed', async () => {
    const { call, request } = setup(allow, true);
    expect(await call({ name: 'bash', arguments: { command: 'rm file' } })).toEqual({ kind: 'allow' });
    expect(request).not.toHaveBeenCalled();
  });

  it('lets one answer settle what dsh asks about the same call', async () => {
    const { call, dshAsks, request } = setup(allow);
    const edit = { name: 'edit_file', arguments: { path: 'a.ts' } };
    expect(await call(edit, () => dshAsks({ toolName: 'edit_file' }))).toBe('allowed-once');
    expect(await call(edit, async () => ({ kind: 'ask' }))).toEqual({ kind: 'allow' });
    expect(request).toHaveBeenCalledTimes(2);
    await dshAsks({ toolName: 'edit_file' });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('leaves it to a person when the user told dsh to ask about something harmless', async () => {
    const { call, dshAsks, request } = setup(allow);
    const read = { name: 'read', arguments: { file_path: 'a.ts' } };
    expect(await call(read, async () => ({ kind: 'ask' }))).toEqual({ kind: 'ask' });
    await call(read, () => dshAsks({ toolName: 'read' }));
    expect(request).toHaveBeenCalledTimes(3);
  });
});

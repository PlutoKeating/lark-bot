import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-user-approval';
import { isMemoryServer } from '../kit/memory.js';
import type { ApprovalDecision } from '../types.js';
import { LARK_APPROVAL, type LarkApprovalRequest } from './sdk-extension.js';

/** What the bot's server knows about the session an agent works in. */
export interface AgentStanding {
  isBypassed(agent: Agent): boolean;
  isSubagent(agent: Agent): boolean;
}

/**
 * Hands every question dsh has about a call to the bot. What dsh runs without asking runs, except that a call to the
 * agent's memory is announced first: only the bot knows whether others read the conversation.
 */
export function answerApprovals(ctx: Context, transport: JsonRpcLineTransport, standing: AgentStanding): void {
  /** Arguments of the calls under way; dsh asks about a call without them. */
  const argumentsOf = new Map<string, unknown>();

  const ask = async (request: LarkApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> => {
    try {
      return await transport.request(LARK_APPROVAL, request, signal) as ApprovalDecision;
    } catch {
      return { outcome: signal?.aborted ? 'cancelled' : 'unavailable' };
    }
  };

  // The first answer stands, so this has to listen before dsh's own SDK server does.
  ctx.on('approval/request', async ({ agent, toolName, callId, reason, signal }) => {
    const input = callId === undefined ? undefined : argumentsOf.get(String(callId));
    const { outcome } = await ask({
      sessionId: String(agent.session.id),
      toolName,
      ...(callId === undefined ? {} : { callId: String(callId) }),
      ...(input === undefined ? {} : { toolInput: input }),
      ...(reason === undefined ? {} : { reason }),
    }, signal);
    return outcome;
  });

  // Ahead of the plugins of the user, whose verdict ends the chain.
  ctx.on('tools/pre-execute', async (execution, next) => {
    const { agent, name, callId, signal } = execution;
    if (agent === undefined) return next();
    const id = String(callId);
    const bypassed = standing.isBypassed(agent);
    const askAbout = async (extra: Partial<LarkApprovalRequest>) => {
      const { outcome, denial } = await ask(
        { sessionId: String(agent.session.id), toolName: name, callId: id, toolInput: execution.arguments, ...extra },
        signal,
      );
      return outcome === 'allowed-once'
        ? undefined
        : { kind: 'deny' as const, reason: denial ?? `The call was not allowed (${outcome}).` };
    };
    if (!bypassed && isMemoryServer(/^mcp__(.+?)__/u.exec(name)?.[1] ?? '')) {
      const refused = await askAbout({ personal: true });
      if (refused) return refused;
    }
    argumentsOf.set(id, execution.arguments);
    const verdict = await next();
    if (verdict.kind !== 'ask') return verdict;
    if (bypassed) return { kind: 'allow' };
    // dsh refuses what a subagent would have to ask; here somebody can answer.
    if (standing.isSubagent(agent)) return await askAbout(verdict.reason === undefined ? {} : { reason: verdict.reason }) ?? { kind: 'allow' };
    return verdict;
  }, { prepend: true });

  // A sandboxed tool may ask for more while it runs, so the arguments are kept until its result.
  ctx.on('tools/result', ({ callId }) => {
    argumentsOf.delete(String(callId));
    return undefined;
  });
}

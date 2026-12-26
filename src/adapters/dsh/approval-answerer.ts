import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-user-approval';
import { policyDenialText, toolApprovalDenial, toolRisk } from '../../policy/tool-policy.js';
import type { ApprovalDecision, PolicyDenial } from '../types.js';
import { LARK_APPROVAL, type LarkApprovalRequest } from './sdk-extension.js';

/**
 * Hands every tool call to the bot before it runs, and every question dsh itself asks about one. The first answer
 * stands, so this has to listen before dsh's own SDK server does.
 */
export function answerApprovals(ctx: Context, transport: JsonRpcLineTransport, isBypassed: (agent: Agent) => boolean): void {
  /** The high-risk call of each agent that was just allowed; dsh need not ask about it again. */
  const inFlightGrant = new WeakMap<Agent, string>();

  const ask = async (request: LarkApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> => {
    try {
      return await transport.request(LARK_APPROVAL, request, signal) as ApprovalDecision;
    } catch {
      return { outcome: signal?.aborted ? 'cancelled' : 'unavailable' };
    }
  };

  ctx.on('approval/request', async ({ agent, toolName, callId, reason, signal }) => {
    if (inFlightGrant.get(agent) === toolName) {
      inFlightGrant.delete(agent);
      return 'allowed-once';
    }
    const { outcome } = await ask({
      sessionId: String(agent.session.id),
      toolName,
      ...(callId === undefined ? {} : { callId: String(callId) }),
      ...(reason === undefined ? {} : { reason }),
    }, signal);
    return outcome;
  });

  ctx.on('tools/pre-execute', async (execution, next) => {
    const { agent, name, callId, signal } = execution;
    if (agent === undefined || isBypassed(agent)) return next();
    const risk = toolRisk({ ...execution, mcpServer: /^mcp__(.+?)__/u.exec(name)?.[1] });
    const { outcome, denial } = await ask(
      { sessionId: String(agent.session.id), toolName: name, callId: String(callId), toolInput: execution.arguments, ...(risk === undefined ? {} : { risk }) },
      signal,
    );
    if (outcome !== 'allowed-once') return { kind: 'deny', reason: policyDenialText(denial ?? denialFor(name, outcome)) };
    // Harmless calls run without a person, so what the user told dsh to ask about still has to be asked.
    if (risk === 'low' || risk === 'personal') return next();
    inFlightGrant.set(agent, name);
    try {
      const decision = await next();
      return decision.kind === 'ask' ? { kind: 'allow' } : decision;
    } finally {
      inFlightGrant.delete(agent);
    }
  });
}

function denialFor(toolName: string, outcome: ApprovalDecision['outcome']): PolicyDenial {
  if (outcome === 'rejected') return toolApprovalDenial(toolName);
  return {
    layer: 'tool-approval',
    reason: `tool ${toolName} did not receive approval (${outcome})`,
    toChange: 'retry only after approval is available, or choose a safer alternative',
  };
}

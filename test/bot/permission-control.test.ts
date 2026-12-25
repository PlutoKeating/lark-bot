import { PlanApprovalRegistry } from '../../src/bot/plan-approvals.js';
import { describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import { PermissionControl } from '../../src/bot/permission-control.js';
import { PermissionPolicyStore } from '../../src/bot/permission-policy-store.js';

function setup() {
  const activeRuns = new ActiveRuns();
  activeRuns.set('a', { runId: 'r', workspaceCwd: '/w', sessionId: () => 'session-a', stop: async () => {} });
  const approvals = new ApprovalRegistry();
  const refreshPermissions = vi.fn().mockResolvedValue(undefined);
  const plans = new PlanApprovalRegistry();
  const control = new PermissionControl({
    store: new PermissionPolicyStore(':memory:'), activeRuns, approvals, plans, agents: { refreshPermissions },
  });
  const approval = approvals.register('a', {
    id: 'x', sessionId: 'session-a', toolName: 'bash', reason: undefined, options: [],
  }, 'session-a');
  const plan = plans.register('a', 'session-a').promise;
  return { control, approval, plan, approvals, plans, refreshPermissions };
}

describe('PermissionControl', () => {
  it('releases everything a running task waits for when all permissions are bypassed', async () => {
    const t = setup();
    await t.control.setGlobal('bypass');
    await expect(t.approval).resolves.toBe('allowed-once');
    expect(t.refreshPermissions).toHaveBeenCalledTimes(1);
    await t.control.setGlobal('ask');
    expect(t.refreshPermissions).toHaveBeenCalledTimes(2);
  });

  it('releases tools for allow, except what only a person may decide', async () => {
    const t = setup();
    void t.approvals.register('a', {
      id: 'guarded', sessionId: 'session-a', toolName: 'bash', reason: undefined, options: [], guarded: true,
    }, 'session-a');
    await t.control.set('a', 'allow');
    await expect(t.approval).resolves.toBe('allowed-once');
    expect(t.approvals.pendingCount('a', 'session-a')).toBe(1);
    expect(t.plans.pendingCount('a', 'session-a')).toBe(1);
  });

  it('does not touch a conversation with its own policy when the global one changes', async () => {
    const t = setup();
    await t.control.set('a', 'ask');
    await t.control.setGlobal('bypass');
    expect(t.approvals.pendingCount('a', 'session-a')).toBe(1);
  });
});

import type { AgentHub } from '../agents/hub.js';
import { log } from '../core/logger.js';
import type { ActiveRuns } from './active-runs.js';
import type { ApprovalRegistry } from './approvals.js';
import type { PermissionPolicy, PermissionPolicyStore } from './permission-policy-store.js';
import type { PlanApprovalRegistry } from './plan-approvals.js';

export interface PermissionControlDeps {
  store: PermissionPolicyStore;
  activeRuns: ActiveRuns;
  approvals: ApprovalRegistry;
  plans: PlanApprovalRegistry;
  agents: Pick<AgentHub, 'refreshPermissions'>;
}

/**
 * Changes a permission policy and applies it to work that is already running:
 * released checks stop waiting, and the agent lifts or restores its own sandbox.
 */
export class PermissionControl {
  constructor(private readonly deps: PermissionControlDeps) {}

  get(scope: string): PermissionPolicy {
    return this.deps.store.get(scope);
  }

  global(): PermissionPolicy {
    return this.deps.store.global();
  }

  inherits(scope: string): boolean {
    return this.deps.store.inherits(scope);
  }

  /** Undefined makes the scope follow the global default. */
  async set(scope: string, policy: PermissionPolicy | undefined): Promise<void> {
    await this.deps.store.set(scope, policy);
    await this.apply();
  }

  async setGlobal(policy: PermissionPolicy): Promise<void> {
    await this.deps.store.setGlobal(policy);
    await this.apply();
  }

  private async apply(): Promise<void> {
    const { activeRuns, agents, approvals, plans, store } = this.deps;
    for (const [scope] of activeRuns.entries()) {
      const policy = store.get(scope);
      if (policy === 'allow' || policy === 'bypass') {
        approvals.settleAll(scope, 'allowed-once', { keepGuarded: policy === 'allow' });
      }
      if (policy === 'bypass') plans.approveAll(scope);
    }
    try {
      await agents.refreshPermissions();
    } catch (error) {
      // The agent process is gone; its next run reads the stored policy.
      log.fail('permission-control', error);
    }
  }
}

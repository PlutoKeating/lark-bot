import type { ScopeValues } from './scope-settings.js';

export class RunPolicyStore {
  constructor(private readonly timeouts: ScopeValues<number> = new Map()) {}

  get(scope: string): number | undefined {
    return this.timeouts.get(scope);
  }

  set(scope: string, runTimeoutMs: number): void {
    this.timeouts.set(scope, runTimeoutMs);
  }

  clear(scope: string): boolean {
    return this.timeouts.delete(scope);
  }
}

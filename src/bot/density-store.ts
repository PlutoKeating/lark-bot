import type { CardDensity } from '../card/density.js';
import type { ScopeValues } from './scope-settings.js';

/** Per-scope card density overrides on top of a default. */
export class DensityStore {
  constructor(private readonly overrides: ScopeValues<CardDensity> = new Map(), private readonly defaultDensity: CardDensity = 'standard') {}

  get(scope: string): CardDensity {
    return this.overrides.get(scope) ?? this.defaultDensity;
  }

  set(scope: string, density: CardDensity): void {
    this.overrides.set(scope, density);
  }

  clear(scope: string): boolean {
    return this.overrides.delete(scope);
  }
}

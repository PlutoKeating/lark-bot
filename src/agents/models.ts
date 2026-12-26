import { setTimeout as delay } from 'node:timers/promises';
import type { AgentModelRoute, ModelListing } from '../adapters/types.js';
import { log } from '../core/logger.js';

export function routeText({ provider, model }: AgentModelRoute): string {
  return `${provider}/${model}`;
}

/** People change providers and models in the agent itself, so an older list is read again. */
const MAX_AGE_MS = 60_000;
/** Whoever opens a menu sees the last list when a new one takes longer than this. */
const PATIENCE_MS = 3_000;

/** What one agent offers, as it says itself. Asking can mean starting the agent, so the last answer is kept. */
export class ModelCatalog {
  private known: { listing: ModelListing; at: number } | undefined;
  private reading: Promise<ModelListing> | undefined;

  constructor(private readonly ask: () => Promise<ModelListing>, private readonly now: () => number = Date.now) {}

  /** What can be chosen now, or a moment ago when the agent is slow or cannot say. */
  async listing(): Promise<ModelListing> {
    const { known } = this;
    if (known === undefined) return this.read();
    if (this.fresh()) return known.listing;
    return Promise.race([
      this.read().catch(() => known.listing),
      delay(PATIENCE_MS, known.listing, { ref: false }),
    ]);
  }

  /** The model the agent uses when none was chosen in the chat. */
  async default(): Promise<AgentModelRoute | undefined> {
    return (await this.listing()).default;
  }

  /** The model someone asks for, `provider/model` or its name alone, among those that can be chosen now. */
  async find(selection: string): Promise<AgentModelRoute | undefined> {
    return match(await this.listing(), selection);
  }

  /** Where a model leads that was chosen before. One that is not listed right now is for the agent to judge. */
  async route(selection: string): Promise<AgentModelRoute | undefined> {
    const separator = selection.indexOf('/');
    const named = separator > 0
      ? { provider: selection.slice(0, separator), model: selection.slice(separator + 1) }
      : undefined;
    const listing = named ? await this.latest().catch(() => undefined) : await this.latest();
    if (listing === undefined) return named;
    return match(listing, selection)
      ?? (named && listing.providers.some(({ id }) => id === named.provider) ? named : undefined);
  }

  /** How a provider is called, from what is known already. */
  providerName(id: string): string {
    return this.known?.listing.providers.find((provider) => provider.id === id)?.displayName ?? id;
  }

  private fresh(): boolean {
    return this.known !== undefined && this.now() - this.known.at < MAX_AGE_MS;
  }

  /** The last answer without waiting for a newer one: a task should not start later because of a list. */
  private async latest(): Promise<ModelListing> {
    if (this.known === undefined) return this.read();
    if (!this.fresh()) void this.read().catch(() => undefined);
    return this.known.listing;
  }

  private read(): Promise<ModelListing> {
    this.reading ??= this.ask().then(
      (listing) => {
        this.known = { listing, at: this.now() };
        return listing;
      },
      (error: unknown) => {
        log.warn('models', 'listing-failed', { error });
        throw error;
      },
    ).finally(() => { this.reading = undefined; });
    return this.reading;
  }
}

function match({ providers, default: standard }: ModelListing, selection: string): AgentModelRoute | undefined {
  for (const { id: provider, models } of providers) {
    const model = models.find(({ id }) => `${provider}/${id}` === selection);
    if (model) return { provider, model: model.id };
  }
  const offering = providers.filter(({ models }) => models.some(({ id }) => id === selection));
  // The provider of the default model wins when several offer it.
  const provider = offering.find(({ id }) => id === standard?.provider) ?? offering[0];
  return provider && { provider: provider.id, model: selection };
}

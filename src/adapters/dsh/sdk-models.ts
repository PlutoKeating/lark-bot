import type { Context } from '@deepseek-ai/cordis';
import type { LlmRuntime } from '@deepseek-ai/dsh-llm';
import type { AgentModelRoute, ModelListing, ProviderSummary } from '../types.js';

/** The part of dsh's service for the default model used here; its package is not a dependency of the bridge. */
interface DefaultModel {
  currentSelection(): AgentModelRoute;
}

/** Ask dsh itself which models it can use, so that the bridge keeps no list of its own. */
export async function listModels(ctx: Context): Promise<ModelListing> {
  const llm = ctx.get('llm') as LlmRuntime;
  const providers = await Promise.all(llm.listProviders().map(async ({ id, name }): Promise<ProviderSummary> => {
    // One provider that does not answer must not hide the others.
    const models = await llm.listModels(id).catch(() => []);
    return { id, displayName: name, models: models.map((model) => ({ id: model.id })) };
  }));
  const chosen = (ctx.get('agentDefaultModel') as DefaultModel | undefined)?.currentSelection();
  if (chosen === undefined) return { providers };
  const { provider, model } = chosen;
  const serving = providers.filter(({ models }) => models.some(({ id }) => id === model));
  // dsh starts out with the API of DeepSeek; whoever only signed in with an account has the same model there.
  const usable = serving.some(({ id }) => id === provider) ? provider : serving[0]?.id ?? provider;
  return { providers, default: { provider: usable, model } };
}

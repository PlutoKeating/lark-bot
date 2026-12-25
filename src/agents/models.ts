import type { AgentModelRoute } from '../adapters/types.js';

export function routeText({ provider, model }: AgentModelRoute): string {
  return `${provider}/${model}`;
}

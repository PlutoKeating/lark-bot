import { expect, it } from 'vitest';
import { listModels } from '../../../src/adapters/dsh/sdk-models.js';

function dsh(served: Record<string, string[] | Error>, chosen?: { provider: string; model: string }) {
  const services: Record<string, unknown> = {
    llm: {
      listProviders: () => Object.keys(served).map((id) => ({ id, name: id.toUpperCase() })),
      listModels: async (id: string) => {
        const answer = served[id]!;
        if (answer instanceof Error) throw answer;
        return answer.map((model) => ({ id: model }));
      },
    },
    ...(chosen ? { agentDefaultModel: { currentSelection: () => chosen } } : {}),
  };
  return listModels({ get: (name: string) => services[name] } as never);
}

it('lists what dsh serves, also next to a provider that fails', async () => {
  expect(await dsh({ a: ['m'], b: new Error('down') }, { provider: 'a', model: 'm' })).toEqual({
    providers: [{ id: 'a', displayName: 'A', models: [{ id: 'm' }] }, { id: 'b', displayName: 'B', models: [] }],
    default: { provider: 'a', model: 'm' },
  });
});

it('takes the default model from the provider that can serve it', async () => {
  const chosen = { provider: 'deepseek-official', model: 'deepseek-flash' };
  expect((await dsh({ 'deepseek-official': [], 'deepseek-account': ['deepseek-flash'] }, chosen)).default)
    .toEqual({ provider: 'deepseek-account', model: 'deepseek-flash' });
  expect((await dsh({ 'deepseek-official': [], 'deepseek-account': [] }, chosen)).default).toEqual(chosen);
});

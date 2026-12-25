import { expect, it, vi } from 'vitest';
import type { AgentService, AgentServices } from '../../src/adapters/types.js';
import { ModelStore } from '../../src/bot/model-store.js';
import { WizardStore } from '../../src/bot/wizard-store.js';
import type { ModelWizardContext } from '../../src/commands/model-wizard.js';
import { handleProviderCardAction } from '../../src/commands/providers.js';
import { modelsOf } from '../fixtures/agent.js';

const SERVICES: AgentService[] = [
  { id: 'alpha', name: 'Alpha', connected: true, fields: [] },
  { id: 'moon', name: 'Moon', connected: false, fields: [{ key: 'account', title: 'Account', placeholder: 'e.g. 12' }] },
  { id: 'moon-cn', name: 'Moon China', connected: false, fields: [] },
];

function setup({ sender = 'ou_admin', chosen }: { sender?: string; chosen?: string } = {}) {
  const shown: string[] = [];
  const show = async (_id: string, card: unknown): Promise<undefined> => { shown.push(JSON.stringify(card)); return undefined; };
  const services = {
    list: vi.fn(async () => SERVICES),
    connect: vi.fn<AgentServices['connect']>(async () => ({ ok: true })),
    disconnect: vi.fn(async () => {}),
  };
  const setDefaultModel = vi.fn(async (_model: string) => {});
  const ctx = {
    scope: 'chat', chatId: 'chat', senderId: sender, cardMessageId: 'om_card',
    channel: { sendCard: show, updateCard: show, sendMarkdown: show },
    modelDirectory: modelsOf(), accessManager: { isAdmin: (id: string) => id === 'ou_admin' },
    models: new ModelStore(), wizards: new WizardStore(),
    resolveDefaultModel: async () => undefined, setDefaultModel, chosenDefaultModel: () => chosen, services,
  } as unknown as ModelWizardContext;
  const act = (value: Record<string, unknown>, form?: Record<string, unknown>) => handleProviderCardAction(value, form, ctx);
  return { act, shown, services, setDefaultModel, last: () => shown.at(-1)! };
}

it('goes straight to the key for an exact name and lets people choose between several matches', async () => {
  const { act, last } = setup();
  await act({ action: 'find' }, { answer: ' Moon ' });
  expect(last()).toContain('填写 Moon 的 API key');
  await act({ action: 'find' }, { answer: 'moo' });
  expect(last()).toContain('选择服务商');
  await act({ action: 'pick', option: 'moon-cn' });
  expect(last()).toContain('填写 Moon China 的 API key');
  await act({ action: 'find' }, { answer: 'nobody' });
  expect(last()).toContain('没有找到这个服务商');
});

it('passes the key and extra fields to the agent and makes the first provider the default', async () => {
  const { act, last, services, setDefaultModel, shown } = setup();
  await act({ action: 'save', id: 'moon' }, { key: ' k-secret ', field_account: '12' });
  expect(services.connect).toHaveBeenCalledWith('moon', 'k-secret', { account: '12' });
  await act({ action: 'save', id: 'alpha' }, { key: 'k-secret' });
  expect(setDefaultModel.mock.calls).toEqual([['alpha/fast']]);
  expect(last()).toContain('默认用 Fast');
  expect(shown.join()).not.toContain('k-secret');
});

it('keeps a default that works and replaces one that no longer exists', async () => {
  const kept = setup({ chosen: 'gateway/model-a' });
  await kept.act({ action: 'save', id: 'alpha' }, { key: 'k' });
  expect(kept.setDefaultModel).not.toHaveBeenCalled();
  const gone = setup({ chosen: 'gone/model' });
  await gone.act({ action: 'save', id: 'alpha' }, { key: 'k' });
  expect(gone.setDefaultModel).toHaveBeenCalledWith('alpha/fast');
});

it('asks again after a refused key and never repeats the key in an error', async () => {
  const { act, last, services, shown } = setup();
  services.connect.mockResolvedValueOnce({ ok: false });
  await act({ action: 'save', id: 'alpha' }, { key: 'k-secret' });
  expect(last()).toContain('不认这个 key');
  services.connect.mockRejectedValueOnce(new Error('cannot store k-secret'));
  await act({ action: 'save', id: 'alpha' }, { key: 'k-secret' });
  expect(last()).toContain('没有保存成功');
  services.connect.mockResolvedValueOnce({ ok: true, problem: 'no balance for k-secret' });
  await act({ action: 'save', id: 'alpha' }, { key: 'k-secret' });
  expect(last()).toContain('no balance for ***');
  expect(shown.join()).not.toContain('k-secret');
});

it('lets only admins see or change providers', async () => {
  const { act, services } = setup({ sender: 'ou_other' });
  for (const action of ['open', 'find', 'pick', 'save', 'remove']) await act({ action, id: 'alpha' }, { key: 'k', answer: 'alpha' });
  expect(services.list).not.toHaveBeenCalled();
  expect(services.connect).not.toHaveBeenCalled();
  expect(services.disconnect).not.toHaveBeenCalled();
});

it('removes a stored key', async () => {
  const { act, last, services } = setup();
  await act({ action: 'remove', id: 'alpha' });
  expect(services.disconnect).toHaveBeenCalledWith('alpha');
  expect(last()).toContain('已移除 Alpha');
});

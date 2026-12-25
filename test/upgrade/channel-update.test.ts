import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstallError } from '../../src/upgrade/app-install.js';
import { ChannelUpdate, type ChannelUpdateOptions } from '../../src/upgrade/channel-update.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const route = { chatId: 'oc_chat', threadId: 'omt_thread', messageId: 'om_card' };
const admin = { scope: 'chat-a', actorId: 'ou_admin' };

async function setup(options: Partial<ChannelUpdateOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-update-'));
  roots.push(root);
  const deps = {
    current: '0.18.0',
    file: join(root, 'update.json'),
    installed: vi.fn(async () => true),
    install: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
    report: vi.fn(async () => {}),
    probe: vi.fn(async () => '0.19.0'),
    ...options,
  };
  const update = new ChannelUpdate(deps);
  const offer = async () => {
    const check = await update.check(admin);
    if (check.kind !== 'available') throw new Error(check.kind);
    return check.offerId;
  };
  return { update, deps, offer };
}

describe('ChannelUpdate', () => {
  it('installs, remembers who asked, and restarts once the administrator confirms', async () => {
    const { update, deps, offer } = await setup();
    const offerId = await offer();
    await expect(update.decide({ ...admin, actorId: 'ou_other', offerId, decision: 'confirm', route }))
      .resolves.toEqual({ kind: 'stale' });
    await expect(update.decide({ ...admin, offerId, decision: 'confirm', route }))
      .resolves.toEqual({ kind: 'started', targetVersion: '0.19.0' });
    await vi.waitFor(() => expect(deps.restart).toHaveBeenCalledOnce());
    expect(deps.install).toHaveBeenCalledWith('0.19.0');
    expect(JSON.parse(await readFile(deps.file, 'utf8'))).toMatchObject({ route, targetVersion: '0.19.0' });
    expect(deps.report).not.toHaveBeenCalled();
  });

  it('reports the update in progress instead of offering or cancelling anything', async () => {
    const { update, deps, offer } = await setup({ install: () => new Promise(() => {}), now: () => 1_000 });
    const [first, second] = [await offer(), await offer()];
    await update.decide({ ...admin, offerId: first, decision: 'confirm', route });
    const progress = { targetVersion: '0.19.0', startedAt: new Date(1_000).toISOString() };
    await expect(update.check(admin)).resolves.toEqual({ kind: 'running', ...progress });
    for (const decision of ['confirm', 'cancel'] as const) {
      await expect(update.decide({ ...admin, offerId: second, decision, route })).resolves.toEqual({ kind: 'busy', ...progress });
    }
    expect(deps.restart).not.toHaveBeenCalled();
    await vi.waitFor(() => access(deps.file));
  });

  it('cancels an offer without starting any update and consumes the card once', async () => {
    const { update, deps, offer } = await setup();
    const input = { ...admin, offerId: await offer(), decision: 'cancel' as const, route };
    await expect(update.decide(input)).resolves.toEqual({ kind: 'cancelled' });
    await expect(update.decide(input)).resolves.toEqual({ kind: 'stale' });
    expect(deps.install).not.toHaveBeenCalled();
  });

  it('keeps running and says why when the new version cannot be installed', async () => {
    const { update, deps, offer } = await setup({
      install: vi.fn().mockRejectedValue(new InstallError('registry-unavailable', 'ETIMEDOUT')),
    });
    await update.decide({ ...admin, offerId: await offer(), decision: 'confirm', route });
    await vi.waitFor(() => expect(deps.report).toHaveBeenCalledWith({ route, targetVersion: '0.19.0', failure: 'registry-unavailable' }));
    expect(deps.restart).not.toHaveBeenCalled();
    await expect(access(deps.file)).rejects.toThrow();
    await expect(update.check(admin)).resolves.toMatchObject({ kind: 'available' });
  });

  it('leaves a bot without a background service to its owner', async () => {
    const { update } = await setup({ installed: async () => false });
    await expect(update.check(admin)).resolves.toEqual({ kind: 'unmanaged', current: '0.18.0', latest: '0.19.0' });
  });

  it('reports the result from the new process, once', async () => {
    const { update, deps } = await setup({ current: '0.19.0' });
    await update.deliver();
    expect(deps.report).not.toHaveBeenCalled();
    const pending = JSON.stringify({ route, targetVersion: '0.19.0', startedAt: '2026-12-25T01:19:00.000Z' });
    await writeFile(deps.file, pending);
    await update.deliver();
    await update.deliver();
    expect(deps.report).toHaveBeenCalledOnce();
    expect(deps.report).toHaveBeenCalledWith({ route, targetVersion: '0.19.0' });
  });

  it('says that an update was cut off when the old version comes back', async () => {
    const { update, deps } = await setup();
    await writeFile(deps.file, JSON.stringify({ route, targetVersion: '0.19.0', startedAt: '2026-12-25T01:19:00.000Z' }));
    await update.deliver();
    expect(deps.report).toHaveBeenCalledWith({ route, targetVersion: '0.19.0', failure: 'interrupted' });
  });
});

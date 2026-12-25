import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  GuardianUpdateHandoff,
  runGuardianUpdateWorker,
  type GuardianUpdateWorkerOptions,
} from '../../src/guardian/update-handoff.js';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { appCli, InstallError, updateFailureHint } from '../../src/upgrade/app-install.js';
import { loadUpgradeState, upgradeStatePath } from '../../src/upgrade/state.js';

/** A data directory of its own whose installation answers with `code`. */
function worker(root: string, code = 0) {
  return {
    paths: resolveAppPaths(root),
    delayMs: 0,
    install: vi.fn<NonNullable<GuardianUpdateWorkerOptions['install']>>(async () => {}),
    run: vi.fn<NonNullable<GuardianUpdateWorkerOptions['run']>>(async () => ({ code, stdout: '', stderr: '' })),
  };
}

describe('GuardianUpdateHandoff', () => {
  it.each([
    ['filesystem-access', '写权限', 'permissions'],
    ['registry-unavailable', '网络中断', 'interrupted'],
    ['version-unavailable', '还没有这个版本', 'does not have this version'],
    ['npm-unavailable', 'npm', 'npm'],
    ['interrupted', '中途被打断', 'cut off'],
    ['upgrade-failed', '/doctor', '/doctor'],
    ['failed', '没有装好', 'could not be installed'],
  ] as const)('renders an actionable safe hint for %s', (code, zh, en) => {
    expect(updateFailureHint(code).zh).toContain(zh);
    expect(updateFailureHint(code).en).toContain(en);
  });

  it('durably accepts one in-flight update and hands it to an isolated worker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-'));
    const file = join(root, 'guardian', 'update.json');
    const launch = vi.fn().mockResolvedValue(undefined);
    const handoff = new GuardianUpdateHandoff({
      file,
      profile: 'work',
      launch,
      now: () => new Date('2026-08-24T00:00:00.000Z'),
      id: () => 'update-1',
    });

    const first = await handoff.start('0.19.0', {
      chatId: 'oc_chat', threadId: 'omt_thread',
    });
    const second = await handoff.start('0.20.0', {
      chatId: 'oc_other',
    });

    expect(first).toEqual({ accepted: true, id: 'update-1' });
    expect(second).toEqual({
      accepted: false, reason: 'busy', id: 'update-1', targetVersion: '0.19.0', startedAt: '2026-08-24T00:00:00.000Z',
    });
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      id: 'update-1', targetVersion: '0.19.0', profile: 'work', stateFile: file,
    }));
    const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    expect(saved).toMatchObject({
      id: 'update-1', status: 'running', targetVersion: '0.19.0',
      route: { chatId: 'oc_chat', threadId: 'omt_thread' },
    });
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
  });

  it('runs the exact npm release through the full guardian-aware upgrade path and records completion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-worker-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-2',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    const options = worker(root);

    await runGuardianUpdateWorker({ stateFile: file, id: 'update-2' }, options);

    expect(options.install).toHaveBeenCalledWith(options.paths, 'lark-bot@0.19.0');
    expect(options.run).toHaveBeenCalledWith(
      process.execPath,
      [appCli(options.paths), 'upgrade', '--profile', 'work', '--yes', '--restart', '--package', 'lark-bot@0.19.0'],
      expect.any(Number),
    );
    // A rollback needs this even when the restart ends the worker.
    expect((await loadUpgradeState(upgradeStatePath(root)))?.lastUpgrade)
      .toMatchObject({ fromVersion: 'none', toVersion: '0.19.0', profile: 'work', pendingRestart: true });
    const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    expect(saved).toMatchObject({ id: 'update-2', status: 'succeeded', delivered: false });
    expect(saved.finishedAt).toEqual(expect.any(String));
  });

  it('delivers a terminal result once, including after the bridge has restarted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-result-'));
    const file = join(root, 'guardian', 'update.json');
    const base = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-3',
    });
    await base.start('0.19.0', { chatId: 'oc_chat' });
    await runGuardianUpdateWorker(
      { stateFile: file, id: 'update-3' },
      worker(root),
    );
    const afterRestart = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined),
    });
    const deliver = vi.fn().mockResolvedValue(undefined);

    await expect(afterRestart.deliverResult(deliver)).resolves.toBe(true);
    await expect(afterRestart.deliverResult(deliver)).resolves.toBe(false);
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      status: 'succeeded', targetVersion: '0.19.0',
      route: { chatId: 'oc_chat' },
    }));
  });

  it('reconciles a worker interrupted by its own managed-profile restart from the reloaded version', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-reconcile-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-4',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });

    await expect(handoff.reconcile('0.19.0')).resolves.toBe('succeeded');
    const deliver = vi.fn().mockResolvedValue(undefined);
    await expect(handoff.deliverResult(deliver)).resolves.toBe(true);
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ status: 'succeeded' }));
  });

  it('notices a worker that died and lets the next update start', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-dead-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined),
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    const during = vi.fn().mockImplementation(async () => {
      await expect(handoff.running()).resolves.toMatchObject({ targetVersion: '0.19.0', workerPid: process.pid });
      return { code: 0, stdout: '', stderr: '' };
    });
    const { id } = JSON.parse(await readFile(file, 'utf8')) as { id: string };
    await runGuardianUpdateWorker({ stateFile: file, id }, { ...worker(root), run: during });
    expect(during).toHaveBeenCalledOnce();

    const { pid } = spawnSync(process.execPath, ['-e', '']);
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    const state = JSON.parse(await readFile(file, 'utf8')) as object;
    await writeFile(file, JSON.stringify({ ...state, workerPid: pid }));

    await expect(handoff.running()).resolves.toBeUndefined();
    await expect(handoff.reconcile('0.18.0')).resolves.toBe('failed');
    const deliver = vi.fn().mockResolvedValue(undefined);
    await handoff.deliverResult(deliver);
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorCode: 'interrupted' }));
    await expect(handoff.start('0.19.0', { chatId: 'oc_chat' })).resolves.toMatchObject({ accepted: true });
  });

  it('records a bounded safe failure category without persisting raw worker output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-failure-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-5',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    await runGuardianUpdateWorker(
      { stateFile: file, id: 'update-5' },
      {
        ...worker(root),
        install: async () => {
          throw new InstallError('filesystem-access', `npm ERR! EACCES token=super-secret /home/private/${'x'.repeat(3_000)}`);
        },
      },
    );

    const deliver = vi.fn().mockResolvedValue(undefined);
    await handoff.deliverResult(deliver);
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      errorCode: 'filesystem-access',
      error: 'could not install the target version (filesystem-access)',
    }));
    const saved = await readFile(file, 'utf8');
    expect(saved).not.toContain('super-secret');
    expect(saved).not.toContain('/home/private');
    expect(saved.length).toBeLessThan(1_000);
  });

  it('does not repeat an upgrade whose finishing steps failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-once-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-once',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    const options = worker(root, 1);
    await runGuardianUpdateWorker({ stateFile: file, id: 'update-once' }, options);
    expect(options.run).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ status: 'failed', errorCode: 'upgrade-failed' });
  });

  it('only finishes the update when another bot of this computer installed the version already', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-shared-'));
    const file = join(root, 'guardian', 'update.json');
    const options = worker(root);
    const app = dirname(dirname(appCli(options.paths)));
    await mkdir(app, { recursive: true });
    await writeFile(join(app, 'package.json'), '{"name":"lark-bot","version":"0.19.0"}');
    const handoff = new GuardianUpdateHandoff({ file, profile: 'work', launch: async () => {}, id: () => 'update-shared' });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    await runGuardianUpdateWorker({ stateFile: file, id: 'update-shared' }, options);
    expect(options.install).not.toHaveBeenCalled();
    expect(options.run).toHaveBeenCalledOnce();
  });

  it('finishes an update that version 0.1.0 started', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-first-'));
    const file = join(root, 'update.json');
    const route = { chatId: 'oc_chat', messageId: 'om_card' };
    await writeFile(file, JSON.stringify({ route, targetVersion: '0.2.0', startedAt: new Date().toISOString() }));
    const handoff = new GuardianUpdateHandoff({ file, profile: 'default' });
    await expect(handoff.reconcile('0.2.0')).resolves.toBe('succeeded');
    const deliver = vi.fn(async () => {});
    await expect(handoff.deliverResult(deliver)).resolves.toBe(true);
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ status: 'succeeded', targetVersion: '0.2.0', route }));
  });

  it('turns an unexpected runner rejection into a durable terminal failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-rejection-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-rejected',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });

    await expect(runGuardianUpdateWorker(
      { stateFile: file, id: 'update-rejected' },
      { ...worker(root), run: vi.fn().mockRejectedValue(new Error('EACCES: private path')) },
    )).resolves.toBeUndefined();

    const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    expect(saved).toMatchObject({
      status: 'failed',
      delivered: false,
      errorCode: 'failed',
    });
    expect(saved.error).not.toContain('private path');
  });

  it('serializes simultaneous confirmations so only one worker can start', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-race-'));
    const file = join(root, 'guardian', 'update.json');
    const launch = vi.fn().mockResolvedValue(undefined);
    let sequence = 0;
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work', launch,
      id: () => `update-${++sequence}`,
    });

    const [first, second] = await Promise.all([
      handoff.start('0.19.0', { chatId: 'oc_a' }),
      handoff.start('0.20.0', { chatId: 'oc_b' }),
    ]);

    expect([first.accepted, second.accepted].sort()).toEqual([false, true]);
    expect(launch).toHaveBeenCalledOnce();
  });

  it('does not reopen a result already reconciled and delivered by the restarted bridge', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-restart-race-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-6',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    const delivered = vi.fn().mockResolvedValue(undefined);
    const run = vi.fn().mockImplementation(async () => {
      await handoff.reconcile('0.19.0');
      await handoff.deliverResult(delivered);
      return { code: 0, stdout: '', stderr: '' };
    });

    await runGuardianUpdateWorker({ stateFile: file, id: 'update-6' }, { ...worker(root), run });

    await expect(handoff.deliverResult(delivered)).resolves.toBe(false);
    expect(delivered).toHaveBeenCalledOnce();
  });

  it('serializes overlapping result polls so a slow Feishu send is still delivered once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'channel-upgrade-delivery-race-'));
    const file = join(root, 'guardian', 'update.json');
    const handoff = new GuardianUpdateHandoff({
      file, profile: 'work',
      launch: vi.fn().mockResolvedValue(undefined), id: () => 'update-7',
    });
    await handoff.start('0.19.0', { chatId: 'oc_chat' });
    await handoff.reconcile('0.19.0');
    const deliver = vi.fn().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

    const outcomes = await Promise.all([
      handoff.deliverResult(deliver),
      handoff.deliverResult(deliver),
    ]);

    expect(outcomes.sort()).toEqual([false, true]);
    expect(deliver).toHaveBeenCalledOnce();
  });
});

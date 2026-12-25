import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runSupervise } from '../../../src/cli/commands/supervise.js';
import { resolveAppPaths } from '../../../src/config/app-paths.js';
import { writeServiceEnv } from '../../../src/service/env-snapshot.js';

describe('runSupervise', () => {
  it('escalates a hung bot from SIGTERM to SIGKILL before exiting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-supervise-'));
    const paths = resolveAppPaths(root);
    const envFile = paths.serviceEnvFile('work');
    await writeServiceEnv(envFile, { LARK_BOT_HOME: root });
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      kill: ReturnType<typeof vi.fn>;
    };
    child.pid = 777;
    child.kill = vi.fn().mockImplementation((signal: string) => {
      if (signal === 'SIGKILL') child.emit('exit', null, 'SIGKILL');
      return true;
    });
    let markSpawned: (() => void) | undefined;
    const spawned = new Promise<void>((resolve) => {
      markSpawned = resolve;
    });
    let releaseSpawnedStatus: (() => void) | undefined;
    const spawnedStatusBlocked = new Promise<void>((resolve) => {
      releaseSpawnedStatus = resolve;
    });
    const readProcessIdentity = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        await spawnedStatusBlocked;
        return undefined;
      });
    const spawn = vi.fn().mockImplementation(() => {
      markSpawned?.();
      return child;
    });
    vi.stubEnv('LARK_BOT_APP_SECRET', 'of another bot');
    vi.stubEnv('LARK_BOT_PERMISSION_DEFAULT', 'bypass');
    vi.useFakeTimers();
    try {
      const run = runSupervise(
        { profile: 'work', envFile },
        {
          cliEntry: '/opt/cli.js',
          childStopGraceMs: 5,
          readProcessIdentity,
          spawn: spawn as never,
        },
      );
      await spawned;
      process.emit('SIGTERM');
      vi.advanceTimersByTime(5);
      releaseSpawnedStatus?.();
      await run;
      expect(spawn).toHaveBeenCalledWith(
        '/usr/bin/env',
        [expect.stringMatching(/^PATH=/), 'node', '/opt/cli.js', 'start', '--profile', 'work', '--env-file', envFile],
        expect.anything(),
      );
      // What starts the supervisor may be another bot; only the service's own settings count.
      const { env } = spawn.mock.calls[0]![2] as { env: NodeJS.ProcessEnv };
      expect(env).toMatchObject({ LARK_BOT_HOME: root, PATH: process.env.PATH });
      expect(env).not.toHaveProperty('LARK_BOT_APP_SECRET');
      expect(env).not.toHaveProperty('LARK_BOT_PERMISSION_DEFAULT');
      expect(child.kill.mock.calls.map((call) => call[0])).toEqual(['SIGTERM', 'SIGKILL']);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }, 1_000);
});

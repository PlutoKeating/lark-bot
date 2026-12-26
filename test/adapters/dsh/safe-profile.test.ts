import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureSafeProfile,
  probeSafeProfile,
  safeProfileName,
  safeProfileRoot,
  SAFE_CORE_BUNDLES,
} from '../../../src/adapters/dsh/safe-profile.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('safe profile provisioning', () => {
  it('creates a core-only profile without third-party plugins', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-safe-'));
    tempDirs.push(dir);
    const dshHome = join(dir, 'dsh-home');
    const env = { DSH_HOME: dshHome };

    const result = await ensureSafeProfile({ home: dir, dshProfile: 'lark-bot', env });
    expect(result.created).toBe(true);
    expect(result.root).toBe(safeProfileRoot(dir, 'lark-bot', env));
    expect(safeProfileName('lark-bot')).toBe('lark-bot-safe');

    const manifest = JSON.parse(await readFile(join(result.root, 'package.json'), 'utf8'));
    expect(manifest.dsh.profile.bundles).toEqual([...SAFE_CORE_BUNDLES]);
    expect(manifest.dsh.profile.bundles).not.toContain('lark-bot');
    expect(await readFile(join(result.root, 'cordis.patch.yml'), 'utf8')).toBe('- id: settings\n  disabled: true\n');
    expect(await readFile(join(result.root, 'cordis.yml'), 'utf8')).toContain('[]');
  });

  it('is idempotent and never overwrites existing files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-safe-idem-'));
    tempDirs.push(dir);
    const first = await ensureSafeProfile({ home: dir, dshProfile: 'lark-bot' });
    const second = await ensureSafeProfile({ home: dir, dshProfile: 'lark-bot' });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
  });

  it('probes the safe profile with dsh --dump-config', async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: 'rows', stderr: '' });
    const result = await probeSafeProfile({
      launch: { command: 'node', args: ['/fake/bin.js', '--profile', 'lark-bot-safe'], profile: 'lark-bot-safe' },
      run,
    });
    expect(result.ok).toBe(true);
    expect(run).toHaveBeenCalledWith('node', [
      '/fake/bin.js',
      '--profile',
      'lark-bot-safe',
      '--dump-config',
    ]);
  });

  it('surfaces probe failures with the stderr tail', async () => {
    const run = vi.fn().mockResolvedValue({
      code: 1,
      stdout: '',
      stderr: 'boom\ncannot resolve bundle @deepseek-ai/dsh-headless\n',
    });
    const result = await probeSafeProfile({
      launch: { command: 'node', args: ['/fake/bin.js', '--profile', 'lark-bot-safe'], profile: 'lark-bot-safe' },
      run,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('cannot resolve bundle');
  });
});

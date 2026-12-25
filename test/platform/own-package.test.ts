import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ownPackageInfo } from '../../src/platform/own-package.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function packageAt(name: string): Promise<{ root: string; deep: string }> {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-own-'));
  roots.push(root);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name, version: '0.6.0' }));
  const deep = join(root, 'dist', 'nested');
  await mkdir(deep, { recursive: true });
  return { root, deep };
}

describe('ownPackageInfo', () => {
  it('finds the package above the running module, at any depth', async () => {
    const { root, deep } = await packageAt('lark-bot');
    expect(ownPackageInfo(join(root, 'dist'))).toEqual({ root, version: '0.6.0' });
    expect(ownPackageInfo(deep)).toEqual({ root, version: '0.6.0' });
  });

  it('passes over other packages on the way up', async () => {
    const { root, deep } = await packageAt('lark-bot');
    await writeFile(join(deep, 'package.json'), JSON.stringify({ name: 'some-other-tool', version: '9.9.9' }));
    expect(ownPackageInfo(deep)).toEqual({ root, version: '0.6.0' });
  });
});

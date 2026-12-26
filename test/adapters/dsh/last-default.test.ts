import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { lastDefault, rememberDefault } from '../../../src/adapters/dsh/last-default.js';

const route = { provider: 'deepseek-account', model: 'deepseek-flash' };
let root: string;

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'last-default-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

it('keeps the last answer of dsh', async () => {
  expect(await lastDefault(root)).toBeUndefined();
  await rememberDefault(join(root, 'new'), route);
  expect(await lastDefault(join(root, 'new'))).toEqual(route);
});

it('gets in the way of nothing when it can be neither written nor read', async () => {
  const file = join(root, 'a-file');
  await writeFile(file, '');
  await rememberDefault(file, route);
  await writeFile(join(root, 'last-default-model.json'), '');
  expect(await lastDefault(root)).toBeUndefined();
});

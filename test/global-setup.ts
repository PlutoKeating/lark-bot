import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Every temporary directory of a run lives under one parent, removed when the run ends, and so does the data directory a test forgot to choose. */
export default async function setup(): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-test-'));
  process.env.TMPDIR = root;
  process.env.LARK_BOT_HOME = join(root, 'home');
  return () => rm(root, { recursive: true, force: true });
}

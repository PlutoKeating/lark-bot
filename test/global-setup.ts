import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Every temporary directory of a run lives under one parent, removed when the run ends. So does the home directory,
 * and the service manager of the user cannot be reached: a test that forgot to inject something changes nothing here.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-test-'));
  process.env.TMPDIR = root;
  process.env.HOME = join(root, 'user');
  process.env.USERPROFILE = process.env.HOME;
  await mkdir(process.env.HOME);
  process.env.LARK_BOT_HOME = join(root, 'home');
  delete process.env.XDG_RUNTIME_DIR;
  delete process.env.DBUS_SESSION_BUS_ADDRESS;
  return () => rm(root, { recursive: true, force: true });
}

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AppPaths } from '../config/app-paths.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { FORMER_PACKAGE_NAME, PACKAGE_NAME } from '../platform/own-package.js';

/**
 * What the startup entries of the system run. It stays where it is while updates replace the installed package, so it
 * finds a package from before the rename after going back to one, and the copy that was put aside when the computer
 * went off in the middle of a swap. The path carries the former name, by which the guardian of 0.2 knows the bot.
 */
export function serviceEntry(paths: AppPaths): string {
  return join(paths.root, FORMER_PACKAGE_NAME, 'dist', 'cli.js');
}

const ENTRY = `// Starts the installed copy of HailIt, which updates replace as a whole.
import { existsSync, renameSync } from 'node:fs';

const at = (path) => new URL('../../' + path, import.meta.url);
const packages = ${JSON.stringify([PACKAGE_NAME, FORMER_PACKAGE_NAME])}.map((name) => at('app/node_modules/' + name + '/dist/cli.js'));
const installed = () => packages.find((file) => existsSync(file));

// An update that is running puts the new copy in place within moments.
for (let left = 30; left > 0 && !installed(); left -= 1) await new Promise((resolve) => setTimeout(resolve, 100));
if (!installed()) {
  try {
    renameSync(at('app.previous'), at('app'));
  } catch (error) {
    // Another bot of this computer may have been faster.
    if (!installed()) throw error;
  }
}
const { main } = await import(installed());
await main();
`;

export async function placeServiceEntry(paths: AppPaths): Promise<string> {
  const file = serviceEntry(paths);
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(join(paths.root, FORMER_PACKAGE_NAME, 'package.json'), '{"type":"module"}\n');
  await writeFileAtomic(file, ENTRY);
  return file;
}

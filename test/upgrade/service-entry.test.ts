import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveAppPaths, type AppPaths } from '../../src/config/app-paths.js';
import { matchProfileProcess } from '../../src/guardian/process.js';
import { placeServiceEntry } from '../../src/upgrade/service-entry.js';

let paths: AppPaths;
beforeEach(async () => { paths = resolveAppPaths(await mkdtemp(join(tmpdir(), 'service entry-'))); });
afterEach(() => rm(paths.root, { recursive: true, force: true }));

async function install(app: string, name: string): Promise<void> {
  const dist = join(app, 'node_modules', name, 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, '..', 'package.json'), '{"type":"module"}');
  await writeFile(join(dist, 'cli.js'), `export async function main() { console.log('${name}', ...process.argv.slice(2)); }`);
}

const start = async (entry: string): Promise<string> =>
  (await promisify(execFile)(process.execPath, [entry, 'start', '--profile', 'work'])).stdout;

describe('what the startup entries run', () => {
  it('starts the installed package with its arguments, also after going back to one from before the rename', async () => {
    await install(paths.appDir, 'hailit');
    const entry = await placeServiceEntry(paths);
    expect(await start(entry)).toBe('hailit start --profile work\n');
    await rm(paths.appDir, { recursive: true });
    await install(paths.appDir, 'lark-bot');
    expect(await start(entry)).toBe('lark-bot start --profile work\n');
    // The guardian of 0.2 looks for exactly this in the path.
    expect(entry.replaceAll('\\', '/')).toMatch(/\/lark-bot\/(?:.*\/)?dist\/cli\.js$/u);
    expect(matchProfileProcess(`node ${entry.replaceAll(' ', '\\ ')} start --profile work`, 'work')).toBe(true);
  });

  it('brings back the copy that was put aside when the computer went off in the middle of an update', async () => {
    await install(`${paths.appDir}.previous`, 'hailit');
    await install(`${paths.appDir}.next`, 'hailit');
    const entry = await placeServiceEntry(paths);
    // Every bot of the computer starts at the same moment.
    expect(await Promise.all([start(entry), start(entry), start(entry)])).toEqual(Array(3).fill('hailit start --profile work\n'));
    await expect(access(`${paths.appDir}.previous`)).rejects.toThrow();
  });

  it('waits for an update that is just putting the new copy in place', async () => {
    await install(`${paths.appDir}.previous`, 'lark-bot');
    await install(`${paths.appDir}.next`, 'hailit');
    const started = start(await placeServiceEntry(paths));
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await rename(`${paths.appDir}.next`, paths.appDir);
    expect(await started).toBe('hailit start --profile work\n');
  });
});

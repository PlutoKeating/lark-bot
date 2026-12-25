import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { installApp } from '../../src/upgrade/app-install.js';
import { GuardianUpdateHandoff, runGuardianUpdateWorker } from '../../src/guardian/update-handoff.js';

afterEach(() => vi.unstubAllEnvs());

async function pack(root: string, manifest: { name: string; [key: string]: unknown }, files: Record<string, string> = {}) {
  const directory = join(root, manifest.name, 'package');
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries({ 'package.json': JSON.stringify(manifest), ...files })) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), content, { mode: 0o755 });
  }
  const file = join(root, `${manifest.name}.tgz`);
  execFileSync('tar', ['-czf', file, '-C', join(root, manifest.name), 'package']);
  return { manifest, tarball: await readFile(file) };
}

describe.skipIf(process.platform === 'win32')('update download with the real npm', () => {
  it('resumes after npm was killed or cut off and keeps what it already has', async () => {
    const root = await mkdtemp(join(tmpdir(), 'update-download-'));
    const paths = resolveAppPaths(root);
    const marker = join(root, 'ran.json');
    const packages = [
      await pack(root, {
        name: 'lark-bot', version: '9.9.9', bin: 'dist/cli.js', dependencies: { 'fake-dependency': '1.0.0' },
      }, {
        'dist/cli.js': `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)));\n`,
      }),
      await pack(root, { name: 'fake-dependency', version: '1.0.0' }),
    ];
    const downloads: string[] = [];
    let stall = true;
    const server = createServer((request, response) => {
      const name = request.url!.split('/')[1]!;
      const found = packages.find(({ manifest }) => manifest.name === name);
      if (!found) return void response.writeHead(404).end('{}');
      const { manifest, tarball } = found;
      const version = manifest.version as string;
      if (!request.url!.endsWith('.tgz')) {
        const dist = {
          tarball: `http://${request.headers.host}/${name}/-/${name}-${version}.tgz`,
          integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
        };
        response.setHeader('content-type', 'application/json');
        return void response.end(JSON.stringify({ name, 'dist-tags': { latest: version }, versions: { [version]: { ...manifest, dist } } }));
      }
      downloads.push(name);
      response.setHeader('content-length', tarball.length);
      if (name === 'lark-bot' && stall) {
        response.write(tarball.subarray(0, 50));
      } else if (name === 'lark-bot' && downloads.filter((entry) => entry === name).length === 2) {
        response.write(tarball.subarray(0, 50));
        setTimeout(() => response.destroy(), 500);
      } else {
        response.end(tarball);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('LARK_BOT_UPGRADE_REGISTRY', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    try {
      const file = join(root, 'guardian', 'update.json');
      const handoff = new GuardianUpdateHandoff({
        file, profile: 'work', launch: async () => undefined, id: () => 'update-1',
      });
      const route = { chatId: 'oc_chat' };
      await handoff.start('9.9.9', route);
      await runGuardianUpdateWorker({ stateFile: file, id: 'update-1' }, {
        paths, delayMs: 0, install: (target, spec) => installApp(target, spec, { timeoutMs: 6_000 }),
      });
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ status: 'failed', errorCode: 'registry-unavailable' });

      stall = false;
      await handoff.start('9.9.9', route);
      await runGuardianUpdateWorker({ stateFile: file, id: 'update-1' }, { paths, delayMs: 0 });
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ status: 'succeeded' });
      expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual(
        ['upgrade', '--profile', 'work', '--yes', '--restart', '--package', 'lark-bot@9.9.9']);
      expect(downloads.toSorted()).toEqual(['fake-dependency', 'lark-bot', 'lark-bot', 'lark-bot']);
    } finally {
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

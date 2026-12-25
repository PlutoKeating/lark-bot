import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../..', import.meta.url));

/** What every process of the bot did with its Feishu connection, oldest first. */
export interface FeishuEntry {
  pid: number;
  source: string;
  event: 'connect' | 'disconnect' | 'send' | 'update';
  content?: unknown;
}

/**
 * Stands in for the Feishu SDK in every process: each connection writes what it does to one log, and
 * whichever process is connected takes the events that wait in the inbox.
 */
function feishuPackage(root: string): string {
  return `import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
const inbox = ${JSON.stringify(join(root, 'inbox'))};
mkdirSync(inbox, { recursive: true });
export async function registerApp() { throw new Error('not in a test'); }
export function createLarkChannel(options) {
  const handlers = {};
  let timer;
  let count = 0;
  const log = (event, content) => appendFileSync(${JSON.stringify(join(root, 'feishu.jsonl'))},
    JSON.stringify({ pid: process.pid, source: options.source ?? 'lark-bot', event, content }) + '\\n');
  const poll = () => {
    for (const name of readdirSync(inbox).filter((entry) => entry.endsWith('.json')).sort()) {
      const mine = join(inbox, name + '.' + process.pid);
      try { renameSync(join(inbox, name), mine); } catch { continue; }
      const { type, event } = JSON.parse(readFileSync(mine, 'utf8'));
      unlinkSync(mine);
      void handlers[type]?.(event);
    }
  };
  return {
    rawClient: {
      httpInstance: { interceptors: { response: { use() {} } } },
      im: { v1: { chat: { get: async () => ({ data: {} }) } } },
      request: async ({ url }) => ({ data: url.includes('/applications/') ? { app: { owner: { owner_id: 'ou_owner' } } } : {} }),
    },
    on: (next) => Object.assign(handlers, next),
    updatePolicy() {},
    getBotIdentity: () => ({ openId: 'ou_bot', name: 'Bot' }),
    getConnectionStatus: () => ({ state: timer ? 'connected' : 'disconnected' }),
    async connect() { timer = setInterval(poll, 50); log('connect'); },
    async disconnect() { clearInterval(timer); timer = undefined; log('disconnect'); },
    async send(_chatId, content) { log('send', content); return { messageId: 'om_' + process.pid + '_' + ++count }; },
    async updateCard(_messageId, card) { log('update', card); },
    async recallMessage() {},
    async addReaction() { return 'reaction'; },
    async removeReaction() {},
  };
}
`;
}

/** An npm registry that offers versions of this build; `patch` puts code in front of one, to break it. */
async function startRegistry(root: string) {
  const versions = new Map<string, { tarball: Buffer; manifest: object }>();
  let latest = '';
  const server = createServer((request, response) => {
    const name = request.url!.split('/').at(-1)!;
    if (name.endsWith('.tgz')) return void response.end(versions.get(name.slice(0, -4))!.tarball);
    response.setHeader('content-type', 'application/json');
    if (name === 'latest') return void response.end(JSON.stringify(versions.get(latest)!.manifest));
    response.end(JSON.stringify({
      name: 'lark-bot',
      'dist-tags': { latest },
      versions: Object.fromEntries([...versions].map(([version, { manifest }]) => [version, manifest])),
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    url,
    close: () => server.close(),
    async publish(version: string, patch = ''): Promise<void> {
      const directory = join(root, 'published', version, 'package');
      await mkdir(join(directory, 'bin'), { recursive: true });
      await cp(join(repository, 'dist'), join(directory, 'dist'), { recursive: true });
      const cli = join(directory, 'dist', 'cli.js');
      await writeFile(cli, `${patch}\n${await readFile(cli, 'utf8')}`);
      // Its dependencies are found above the data directory, so nothing is downloaded from the network.
      const manifest = { name: 'lark-bot', version, type: 'module', bin: 'dist/cli.js' };
      await writeFile(join(directory, 'package.json'), JSON.stringify(manifest));
      const file = join(root, 'published', `${version}.tgz`);
      execFileSync('tar', ['-czf', file, '-C', dirname(directory), 'package']);
      const tarball = await readFile(file);
      versions.set(version, {
        tarball,
        manifest: {
          ...manifest,
          dist: { tarball: `${url}/${version}.tgz`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}` },
        },
      });
      latest = version;
    },
  };
}

/** A computer of its own: a home without systemd, a registry and a Feishu that every process shares. */
export async function runtimeHome(root: string) {
  const modules = join(root, 'node_modules');
  await mkdir(join(modules, '@larksuite', 'channel'), { recursive: true });
  for (const name of await readdir(join(repository, 'node_modules'))) {
    if (!name.startsWith('.') && name !== '@larksuite') await symlink(join(repository, 'node_modules', name), join(modules, name));
  }
  await writeFile(join(modules, '@larksuite', 'channel', 'package.json'), '{"name":"@larksuite/channel","type":"module","exports":"./index.js"}');
  await writeFile(join(modules, '@larksuite', 'channel', 'index.js'), feishuPackage(root));
  await mkdir(join(root, 'inbox'));
  // Whatever this computer runs, the bot under test finds no service manager.
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'bin', 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

  let count = 0;
  const deliver = async (type: string, event: object): Promise<void> => {
    count += 1;
    const file = join(root, 'inbox', String(count).padStart(4, '0'));
    await writeFile(file, JSON.stringify({ type, event }));
    await rename(file, `${file}.json`);
  };
  return {
    registry: await startRegistry(root),
    path: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
    async feishu(): Promise<FeishuEntry[]> {
      const text = await readFile(join(root, 'feishu.jsonl'), 'utf8').catch(() => '');
      return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as FeishuEntry);
    },
    say: (content: string) => deliver('message', {
      messageId: `om_in_${String(count)}`, chatId: 'oc_private', chatType: 'p2p', senderId: 'ou_owner', content,
      rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: false, createTime: Date.now(),
    }),
    press: (value: unknown) => deliver('cardAction', {
      chatId: 'oc_private', messageId: 'om_card', operator: { openId: 'ou_owner' }, action: { value },
    }),
  };
}

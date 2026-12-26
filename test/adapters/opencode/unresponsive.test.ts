import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OpenCodeAdapter } from '../../../src/adapters/opencode/adapter.js';
import type { AgentEvent, AgentRun } from '../../../src/adapters/types.js';

/**
 * Takes requests and never comes back to the ones named in `hang`: one line per start, the path that hangs
 * and optionally the directory. Every start and every prompt is written to `log`.
 */
const SERVER = String.raw`#!/usr/bin/env node
const { createServer } = require('node:http');
const { appendFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const note = (line) => appendFileSync(join(__dirname, 'log'), line + '\n');
note(process.env.OPENCODE_DISABLE_FILEWATCHER ? 'start unwatched' : 'start');
const starts = readFileSync(join(__dirname, 'log'), 'utf8').split('\n').filter((line) => line.startsWith('start')).length;
const [hangs, only = ''] = (readFileSync(join(__dirname, 'hang'), 'utf8').split('\n')[starts - 1] ?? '').split(' ');
let stream;
const send = (type, data, location) => stream.write('data: ' + JSON.stringify({ type, data, location }) + '\n\n');
createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    const { pathname: path, searchParams } = new URL(request.url, 'http://x');
    const directory = searchParams.get('location[directory]') ?? '';
    if (path === hangs && directory.endsWith(only)) return;
    const reply = (value) => response.end(JSON.stringify({ data: value }));
    if (path === '/api/event') {
      stream = response;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      return send('server.connected', {});
    }
    if (path === '/api/model') {
      send('plugin.updated', {}, { directory });
      return reply([]);
    }
    const [, id] = /^\/api\/session\/([^/]+)/.exec(path) ?? [];
    if (path.endsWith('/prompt')) {
      note('prompt ' + JSON.parse(body).text);
      reply({ id: 'msg_1' });
      return setTimeout(() => {
        send('session.inbox.delivered', { sessionID: id, inboxID: 'msg_1' });
        send('session.execution.succeeded', { sessionID: id });
      }, body.includes('slow') ? 3000 : 10);
    }
    if (path === '/api/session') return reply(request.method === 'GET' ? [] : { id: JSON.parse(body).id });
    reply(id ? { id } : []);
  });
}).listen(0, '127.0.0.1', function () { console.log(JSON.stringify({ url: 'http://127.0.0.1:' + this.address().port })); });
`;
const LIMIT_MS = 1_000;

let root: string;
let adapter: OpenCodeAdapter;

const hang = (...starts: string[]): Promise<void> => writeFile(join(root, 'hang'), starts.join('\n'));
const logged = async (): Promise<string[]> => (await readFile(join(root, 'log'), 'utf8').catch(() => '')).trim().split('\n');
const say = (prompt: string, cwd = root): AgentRun => adapter.run({
  runId: prompt, runtimeKey: prompt, prompt, cwd, sessionId: undefined, model: undefined, images: undefined, stopGraceMs: undefined,
});
const all = async (run: AgentRun): Promise<AgentEvent[]> => {
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  return events;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lark-bot-unresponsive-'));
  const command = join(root, 'opencode');
  await writeFile(command, SERVER);
  await chmod(command, 0o755);
  adapter = new OpenCodeAdapter({ command, stateDir: join(root, 'state') }, undefined, undefined, [LIMIT_MS, LIMIT_MS]);
});

afterEach(async () => {
  await adapter.dispose();
  await rm(root, { recursive: true, force: true });
});

it.each(['/api/event', '/api/model'])('starts OpenCode once more when it never answers %s, and the message still gets there once', async (path) => {
  await hang(path);
  expect((await all(say('hello'))).at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  expect(await logged()).toEqual(['start', 'start unwatched', 'prompt hello']);
}, 20_000);

it('says so when it stays silent, and the next message gets a new start', async () => {
  await hang('/api/model', '/api/model');
  const since = Date.now();
  expect((await all(say('hello'))).at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('OpenCode 没有反应') as string });
  expect(Date.now() - since).toBeLessThan(10 * LIMIT_MS);
  expect((await all(say('again'))).at(-1)).toMatchObject({ type: 'done' });
  expect(await logged()).toEqual(['start', 'start unwatched', 'start unwatched', 'prompt again']);
}, 20_000);

it('gets every message there that waited for the same start', async () => {
  await hang('/api/model');
  const ends = await Promise.all(['one', 'two', 'three'].map(async (prompt) => (await all(say(prompt))).at(-1)));
  expect(ends).toEqual(ends.map(() => expect.objectContaining({ type: 'done', terminationReason: 'normal' }) as unknown));
  expect((await logged()).sort()).toEqual(['prompt one', 'prompt three', 'prompt two', 'start', 'start unwatched']);
}, 20_000);

it('does not take OpenCode away from work that is going on', async () => {
  await hang('/api/model /stuck');
  const working = all(say('slow'));
  while (!(await logged()).includes('prompt slow')) await new Promise((resolve) => { setTimeout(resolve, 20); });
  expect((await all(say('other', join(root, 'stuck')))).at(-1)).toMatchObject({ type: 'error' });
  expect((await working).at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  expect(await logged()).toEqual(['start', 'prompt slow']);
}, 20_000);

it('stops at once while it is still waiting', async () => {
  await hang('/api/model', '/api/model');
  const run = say('hello');
  const events = all(run);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  await run.stop();
  expect((await events).at(-1)).toMatchObject({ terminationReason: 'interrupted' });
}, 20_000);

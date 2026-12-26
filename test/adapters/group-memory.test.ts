import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpRuntimeOptions } from 'acpx/runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeCode, codex } from '../../src/adapters/acp/index.js';
import { SdkDshAdapter } from '../../src/adapters/dsh/sdk-adapter.js';
import { openCode } from '../../src/adapters/opencode/index.js';
import type { AgentAdapter, AgentRunOptions } from '../../src/adapters/types.js';
import { FakeHarnessClient } from './dsh/fake-harness-client.js';

const acp = vi.hoisted(() => ({ opened: [] as Array<{ env: Record<string, string>; sessions: object[] }> }));
vi.mock('../../src/adapters/acp/connector.js', () => ({ installConnector: async () => '/connector.js' }));
vi.mock('acpx/runtime', () => ({
  createFileSessionStore: () => ({}),
  inspectAgentModels: async () => undefined,
  createAcpRuntime: ({ agentProcessEnv }: AcpRuntimeOptions) => {
    const opened = { env: agentProcessEnv as Record<string, string>, sessions: [] as object[] };
    acp.opened.push(opened);
    return {
      ensureSession: async (session: { sessionKey: string }) => { opened.sessions.push(session); return { sessionKey: session.sessionKey }; },
      startTurn: () => ({ events: (async function* () { /* nothing to say */ })(), result: Promise.resolve({ status: 'completed' }), cancel: async () => undefined }),
      getStatus: async () => ({}),
    };
  },
}));

/** Enough of OpenCode for one message, with GleanIt among its MCP servers. It writes down what it is told. */
const OPENCODE = String.raw`#!/usr/bin/env node
const { createServer } = require('node:http');
const { appendFileSync } = require('node:fs');
const note = (value) => appendFileSync(require('node:path').join(__dirname, 'log'), JSON.stringify({ memory: process.env.GLEANIT_MANAGED_RUN ?? 'on', ...value }) + '\n');
let stream;
const send = (type, data, location) => stream.write('data: ' + JSON.stringify({ type, data, location }) + '\n\n');
createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    const { pathname: path, searchParams } = new URL(request.url, 'http://x');
    const reply = (value) => response.end(JSON.stringify({ data: value }));
    if (path === '/api/event') {
      stream = response;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      return send('server.connected', {});
    }
    if (path === '/api/model') { send('plugin.updated', {}, { directory: searchParams.get('location[directory]') }); return reply([]); }
    if (path === '/api/mcp') return reply([{ name: 'gleanit' }, { name: 'files' }]);
    const [, id] = /^\/api\/session\/([^/]+)/.exec(path) ?? [];
    if (request.method === 'PATCH') note({ permissions: JSON.parse(body).permissions });
    if (path.endsWith('/prompt')) {
      note({ metadata: JSON.parse(body).metadata });
      reply({ id: 'msg_1' });
      return setTimeout(() => { send('session.inbox.delivered', { sessionID: id, inboxID: 'msg_1' }); send('session.execution.succeeded', { sessionID: id }); }, 10);
    }
    if (path === '/api/session') return reply(request.method === 'GET' ? [] : { id: JSON.parse(body).id });
    reply(id ? { id } : []);
  });
}).listen(0, '127.0.0.1', function () { console.log(JSON.stringify({ url: 'http://127.0.0.1:' + this.address().port })); });
`;

let root: string;
let adapter: AgentAdapter | undefined;
beforeEach(async () => {
  acp.opened.length = 0;
  root = await mkdtemp(join(tmpdir(), 'group-memory-'));
});
afterEach(async () => {
  await adapter?.dispose();
  adapter = undefined;
  await rm(root, { recursive: true, force: true });
});

const turn = (shared: boolean): AgentRunOptions => ({
  runId: `r-${shared}`, runtimeKey: `k-${shared}`, prompt: 'hi', cwd: root, sessionId: undefined, model: undefined, images: undefined, stopGraceMs: undefined, shared,
});
const finish = async (options: AgentRunOptions): Promise<void> => {
  for await (const event of adapter!.run(options).events) if (event.type === 'error') throw new Error(event.message);
};

/** Where others read along, nothing the person told the agent alone may come up by itself. */
describe('private memories stay out of groups', () => {
  it('Claude Code works there in a process with a quiet memory, and without the tools of it', async () => {
    adapter = claudeCode.create({ stateDir: root });
    await finish(turn(false));
    await finish(turn(true));
    const [alone, group] = acp.opened;
    expect(alone!.env.GLEANIT_MANAGED_RUN).toBeUndefined();
    expect(alone!.sessions).toEqual([expect.not.objectContaining({ sessionOptions: expect.anything() as object })]);
    expect(group!.env.GLEANIT_MANAGED_RUN).toBe('hailit-shared');
    expect(group!.sessions).toEqual([expect.objectContaining({ sessionOptions: { disallowedTools: ['mcp__plugin_gleanit_gleanit', 'mcp__gleanit'] } })]);
  });

  it('Codex works there in a process with a quiet memory', async () => {
    adapter = codex.create({ stateDir: root });
    await finish(turn(true));
    await finish(turn(false));
    expect(acp.opened.map(({ env }) => env.GLEANIT_MANAGED_RUN)).toEqual(['hailit-shared', undefined]);
  });

  it('OpenCode has a quiet memory there, asks before it uses the tools of it, and tells plugins that others read along', async () => {
    const command = join(root, 'opencode');
    await writeFile(command, OPENCODE);
    await chmod(command, 0o755);
    adapter = openCode.create({ stateDir: join(root, 'state'), command });
    await finish(turn(false));
    await finish(turn(true));
    const log = (await readFile(join(root, 'log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as object);
    expect(log).toEqual([
      { memory: 'on', permissions: [] }, { memory: 'on' },
      { memory: 'hailit-shared', permissions: [{ action: 'gleanit_*', resource: '*', effect: 'ask' }] }, { memory: 'hailit-shared', metadata: { audience: 'shared' } },
    ]);
  });

  it('DeepSeek Harness works there in a process of its own', async () => {
    const made: boolean[] = [];
    adapter = new SdkDshAdapter({
      launch: () => ({ command: 'node', args: ['bin.js', '--profile', 'p'], profile: 'p' }),
      defaultRoute: { provider: 'p', model: 'm' },
      clientFactory: (_cwd, _options, shared) => { made.push(shared); return new FakeHarnessClient().asClient(); },
    });
    for (const shared of [false, true]) adapter.run({ ...turn(shared), runtimeKey: 'same' });
    await vi.waitFor(() => expect(made).toEqual([false, true]));
  });
});

import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpenCodeAdapter } from '../../../src/adapters/opencode/adapter.js';
import type { AgentEvent, AgentRunOptions } from '../../../src/adapters/types.js';

/**
 * A stand-in server whose event stream breaks before it says that the prompt arrived. What happened
 * meanwhile (a new subagent asks for approval, then everything ends) is only visible by asking again.
 */
const SERVER = String.raw`#!/usr/bin/env node
const { createServer } = require('node:http');
let stream, streams = 0, approved = false;
const send = (type, data, location) => stream.write('data: ' + JSON.stringify({ type, data, location }) + '\n\n');
createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    const path = request.url.split('?')[0];
    const reply = (value) => response.end(JSON.stringify({ data: value }));
    if (path === '/api/event') {
      stream = response;
      streams += 1;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      return send('server.connected', {});
    }
    if (path.endsWith('/prompt')) {
      reply({ id: 'msg_1' });
      return setTimeout(() => stream.destroy(), 50);
    }
    if (path.endsWith('/reply')) {
      approved = true;
      reply(null);
      return setTimeout(() => stream.destroy(), 50);
    }
    if (path === '/api/session/active') return reply(approved ? {} : { ses_2: { type: 'running' } });
    if (path.endsWith('/permission')) {
      return reply(approved || !path.includes('ses_2') ? [] : [{ id: 'per_1', sessionID: 'ses_2', action: 'shell', resources: ['ls'] }]);
    }
    if (path.endsWith('/form') || path.endsWith('/inbox')) return reply([]);
    if (path === '/api/model') {
      send('plugin.updated', {}, { directory: new URL(request.url, 'http://x').searchParams.get('location[directory]') });
      return reply([]);
    }
    if (request.url.startsWith('/api/session?parentID=ses_1&')) return reply([{ id: 'ses_2' }]);
    if (path.endsWith('/message')) return reply([{ type: 'assistant', content: [{ type: 'text', text: 'the answer' }] }]);
    if (path === '/api/session') return reply(request.method === 'GET' ? [] : { id: JSON.parse(body).id });
    reply(path.startsWith('/api/session/') ? { id: 'ses_1' } : []);
  });
}).listen(0, '127.0.0.1', function () { console.log(JSON.stringify({ url: 'http://127.0.0.1:' + this.address().port })); });
`;

let root: string;
let adapter: OpenCodeAdapter;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lark-bot-reconnect-'));
  const command = join(root, 'opencode');
  await writeFile(command, SERVER);
  await chmod(command, 0o755);
  adapter = new OpenCodeAdapter({ command, stateDir: join(root, 'state') });
});

afterEach(async () => {
  await adapter.dispose();
  await rm(root, { recursive: true, force: true });
});

it('recovers the approval request and the answer that a broken event stream missed', async () => {
  const onApprovalRequest = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => ({ outcome: 'allowed-once' }));
  // `canResume` is true for an unknown id, so the run keeps the id the stand-in reports as active.
  const run = adapter.run({
    runId: 'r', runtimeKey: 'scope', prompt: 'hi', cwd: root, sessionId: 'ses_1',
    model: undefined, images: undefined, stopGraceMs: undefined, onApprovalRequest,
  });
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  expect(onApprovalRequest).toHaveBeenCalledTimes(1);
  expect(events.filter(({ type }) => type === 'final_text')).toEqual([{ type: 'final_text', content: 'the answer' }]);
  expect(events.at(-1)).toEqual({ type: 'done', sessionId: 'ses_1', terminationReason: 'normal' });
}, 20_000);

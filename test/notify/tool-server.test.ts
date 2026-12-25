import { afterEach, expect, it, vi } from 'vitest';
import { ToolServer, type AgentTool } from '../../src/notify/tool-server.js';

let server: ToolServer;
afterEach(() => server.stop());

const echo: AgentTool = {
  name: 'echo',
  description: 'says it again',
  inputSchema: {
    type: 'object', required: ['text'],
    properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['a', 'b'] }, tags: { type: 'array' } },
  },
  run: async (args, { sessionId }) => ({ ok: true, text: `${sessionId}: ${String(args.text)}` }),
};

async function start(tool: AgentTool = echo): Promise<void> {
  server = new ToolServer({
    instructions: 'be kind',
    tools: [tool],
    sessionOf: (meta) => meta.session as string | undefined,
    heartbeatMs: 20,
  });
  await server.start();
}

const post = (body: unknown, init: RequestInit = {}): Promise<Response> => fetch(server.url!, {
  method: 'POST', body: JSON.stringify(body), ...init,
  headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json', ...init.headers },
});
const call = (args: unknown, session: string | undefined = 's1', id = 1, init?: RequestInit): Promise<Response> =>
  post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'echo', arguments: args, _meta: { session } } }, init);
const resultOf = async (response: Response): Promise<{ content: Array<{ text: string }>; isError: boolean }> => {
  const data = (await response.text()).split('\n').find((line) => line.startsWith('data: '))!;
  return (JSON.parse(data.slice(6)) as { result: { content: Array<{ text: string }>; isError: boolean } }).result;
};

it('refuses callers without the token and anything but a request', async () => {
  await start();
  expect((await fetch(server.url!, { method: 'POST', body: '{}' })).status).toBe(401);
  expect((await post({}, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
  expect((await fetch(server.url!, { headers: { authorization: `Bearer ${server.token}` } })).status).toBe(405);
});

it('introduces itself, lists its tools and rejects unknown methods', async () => {
  await start();
  const ask = async (method: string, params = {}): Promise<unknown> =>
    (await post({ jsonrpc: '2.0', id: 1, method, params })).json();
  expect(await ask('initialize', { protocolVersion: '2025-06-18' })).toMatchObject({ result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, instructions: 'be kind' } });
  expect(await ask('tools/list')).toMatchObject({ result: { tools: [{ name: 'echo', inputSchema: echo.inputSchema }] } });
  expect(await ask('resources/list')).toMatchObject({ error: { code: -32601 } });
});

it('runs a tool for the session that called it', async () => {
  await start();
  expect(await resultOf(await call({ text: 'hi' }))).toEqual({ content: [{ type: 'text', text: 's1: hi' }], isError: false });
});

it.each([
  [{}, 'text is required'],
  [{ text: ' ' }, 'text is required'],
  [{ text: 1 }, 'text must be a string'],
  [{ text: 'x', kind: 'c' }, 'kind must be one of: a, b'],
  [{ text: 'x', tags: [1] }, 'tags must be a list of strings'],
  [{ text: 'x', other: 1 }, 'unknown argument: other'],
])('tells the model what is wrong with %j', async (args, problem) => {
  await start();
  expect(await resultOf(await call(args))).toEqual({ content: [{ type: 'text', text: problem }], isError: true });
});

it('does nothing for a call that names no session', async () => {
  const run = vi.fn(echo.run);
  await start({ ...echo, run });
  const response = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'x' } } });
  expect((await resultOf(response)).isError).toBe(true);
  expect(run).not.toHaveBeenCalled();
});

it('shows signs of life while a person decides', async () => {
  await start({ ...echo, run: () => new Promise((resolve) => { setTimeout(() => resolve({ ok: true, text: 'decided' }), 120); }) });
  const body = await (await call({ text: 'x' })).text();
  expect(body).toContain(': waiting');
  expect(body).toContain('decided');
});

it.each(['notification', 'hang-up'])('stops waiting when the agent gives up by %s', async (way) => {
  const aborted = vi.fn();
  await start({
    ...echo,
    run: (_args, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted(); resolve({ ok: false, text: 'cancelled' }); });
    }),
  });
  const controller = new AbortController();
  const response = await call({ text: 'x' }, 's1', 7, { signal: controller.signal });
  if (way === 'hang-up') controller.abort();
  else await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
  await vi.waitFor(() => expect(aborted).toHaveBeenCalledTimes(1));
  if (way === 'notification') expect((await resultOf(response)).isError).toBe(true);
});

it('cancels a call only for the connection that made it', async () => {
  const aborted: string[] = [];
  let calls = 0;
  await start({
    ...echo,
    run: (args, { signal }) => new Promise((resolve) => {
      calls += 1;
      signal.addEventListener('abort', () => { aborted.push(String(args.text)); resolve({ ok: false, text: 'cancelled' }); });
    }),
  });
  const connect = async (): Promise<RequestInit> => {
    const response = await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
    return { headers: { 'mcp-session-id': response.headers.get('mcp-session-id')! } };
  };
  const [a, b] = [await connect(), await connect()];
  // Every connection numbers its calls from the start.
  await Promise.all([call({ text: 'a' }, 's1', 2, a), call({ text: 'b' }, 's2', 2, b)]);
  expect(calls).toBe(2);
  await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }, a);
  await vi.waitFor(() => expect(aborted).toEqual(['a']));
});

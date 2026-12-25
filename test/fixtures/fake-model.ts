import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeModel {
  url: string;
  /** Text of the last message of every request, oldest first. */
  readonly seen: string[];
  /** Authorization header of every request that was accepted; `wrong-key` is not. */
  readonly keys: string[];
  /** System prompt of every request. */
  readonly systems: string[];
  /** Names of the tools every request offered. */
  readonly offered: string[][];
  close(): Promise<void>;
}

/**
 * An OpenAI-compatible model that follows orders in the user's text: `CALL <tool> <json> END` calls
 * that tool, `THEN CALL …` another one after it, `TASK <command>` in the prompt of a subagent runs that command, `SLOW` streams for eight seconds, everything else gets three short tokens. It lists the models `first` and `brand-new`.
 */
export async function startFakeModel({ shellTool = 'shell' } = {}): Promise<FakeModel> {
  const seen: string[] = [];
  const keys: string[] = [];
  const systems: string[] = [];
  const offered: string[][] = [];
  let closed: string | undefined;
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      void (async () => {
        if (request.headers.authorization === 'Bearer wrong-key') {
          response.writeHead(401, { 'content-type': 'application/json' });
          return void response.end(JSON.stringify({ error: { message: 'Authentication Fails', type: 'authentication_error' } }));
        }
        if (request.method === 'GET') {
          // Whoever holds the limited key has to find out by trying.
          if (request.headers.authorization === 'Bearer limited-key') return void response.writeHead(404).end();
          response.writeHead(200, { 'content-type': 'application/json' });
          return void response.end(JSON.stringify({ data: [{ id: 'first' }, { id: 'brand-new' }] }));
        }
        // A good key of an account that may not use the first model it is tried on.
        if (request.headers.authorization === 'Bearer limited-key') {
          const { model } = JSON.parse(body) as { model: string };
          closed ??= model;
          if (model === closed) {
            response.writeHead(403, { 'content-type': 'application/json' });
            return void response.end(JSON.stringify({ error: { message: 'No access to this model', type: 'permission_error' } }));
          }
        }
        keys.push(request.headers.authorization ?? '');
        const { messages, tools } = JSON.parse(body) as {
          messages: Array<{ role: string; content: unknown }>;
          tools?: Array<{ function: { name: string } }>;
        };
        systems.push(JSON.stringify(messages.filter(({ role }) => role === 'system')));
        offered.push((tools ?? []).map((tool) => tool.function.name));
        const last = messages[messages.length - 1]!;
        const text = typeof last.content === 'string' ? last.content : JSON.stringify(last.content).replaceAll('\\"', '"');
        seen.push(text);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (delta: object, finish: string | null = null): void => {
          response.write(`data: ${JSON.stringify({
            id: 'x', object: 'chat.completion.chunk', created: 1, model: 'fake',
            choices: [{ index: 0, delta, finish_reason: finish }],
            ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
          })}\n\n`);
        };
        // What a subagent is told to do is part of an order itself, so it has a form of its own.
        const task = /^(You are a subagent|TASK )/u.test(text) ? /TASK (.+)/u.exec(text)?.[1] : undefined;
        // `… THEN CALL …` makes the second call once the first has answered.
        const order = messages.findLast(({ role }) => role === 'user');
        const then = last.role === 'tool' && messages.at(-2)?.role === 'assistant' && messages.at(-3) === order
          ? / THEN CALL (\S+) (\{.*?\}) END/su.exec(typeof order?.content === 'string' ? order.content : JSON.stringify(order?.content).replaceAll('\\"', '"'))
          : null;
        const call = last.role !== 'user' ? then
          : task === undefined ? /CALL (\S+) (\{.*?\}) END/su.exec(text)
          : ['', shellTool, JSON.stringify({ command: task, description: 'task' })];
        // A summary of the conversation has to follow the form it is asked for in.
        const template = /<template>\n(.*?)<\/template>/su.exec(text)?.[1];
        if (call) {
          send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${seen.length}_${Date.now()}`, type: 'function', function: { name: call[1], arguments: call[2] } }] });
          send({}, 'tool_calls');
        } else if (template !== undefined) {
          send({ role: 'assistant', content: template });
          send({}, 'stop');
        } else {
          const slow = text.includes('SLOW');
          for (let i = 0; i < (slow ? 40 : 3) && !response.destroyed; i += 1) {
            send({ role: 'assistant', content: `tok${i} ` });
            if (slow) await new Promise((resolve) => { setTimeout(resolve, 200); });
          }
          send({}, 'stop');
        }
        response.end('data: [DONE]\n\n');
      })();
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    seen,
    keys,
    systems,
    offered,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

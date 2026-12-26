import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeModel {
  url: string;
  /** Text of the last message of every request, oldest first. */
  readonly seen: string[];
  /** Authorization header of every request. */
  readonly keys: string[];
  /** Id of the model every request asked for. */
  readonly models: string[];
  /** System prompt of every request. */
  readonly systems: string[];
  /** Names of the tools every request offered. */
  readonly offered: string[][];
  /** While set, every request is refused. */
  refusing: boolean;
  close(): Promise<void>;
}

interface Message { role: string; content: unknown }

/** One request, whichever of the usual interfaces it came through. */
interface Asked {
  model: string;
  messages: Message[];
  tools: string[];
}

/** How an interface writes an answer down. */
interface Voice {
  say(text: string): void;
  call(id: string, name: string, args: string): void;
  end(): void;
}

type Body = Record<string, any>;

function askedOf(path: string, body: Body): Asked {
  if (path.endsWith('/messages')) {
    return {
      model: body.model,
      messages: [
        { role: 'system', content: body.system },
        ...(body.messages as Message[]).map((message): Message => Array.isArray(message.content) && message.content.some(({ type }) => type === 'tool_result')
          ? { role: 'tool', content: message.content } : message),
      ],
      tools: (body.tools ?? []).map((tool: Body) => tool.name),
    };
  }
  if (path.endsWith('/responses')) {
    return {
      model: body.model,
      messages: [
        { role: 'system', content: body.instructions },
        ...(body.input as Body[]).flatMap((item): Message[] => item.type === 'message' ? [{ role: item.role === 'developer' ? 'system' : item.role, content: item.content }]
          : item.type === 'function_call' || item.type === 'custom_tool_call' ? [{ role: 'assistant', content: item.arguments ?? item.input }]
            : item.type === 'function_call_output' || item.type === 'custom_tool_call_output' ? [{ role: 'tool', content: item.output }] : []),
      ],
      tools: (body.tools ?? []).flatMap((tool: Body) => tool.tools?.map((inner: Body) => `${tool.name}/${inner.name}`) ?? [tool.name ?? tool.type]),
    };
  }
  return { model: body.model, messages: body.messages, tools: (body.tools ?? []).map((tool: Body) => tool.function.name) };
}

function chatVoice(response: ServerResponse): Voice {
  let finish = 'stop';
  const send = (delta: object, reason: string | null = null): void => {
    response.write(`data: ${JSON.stringify({
      id: 'x', object: 'chat.completion.chunk', created: 1, model: 'fake',
      choices: [{ index: 0, delta, finish_reason: reason }],
      ...(reason ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
    })}\n\n`);
  };
  return {
    say: (content) => send({ role: 'assistant', content }),
    call: (id, name, args) => {
      send({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] });
      finish = 'tool_calls';
    },
    end: () => { send({}, finish); response.end('data: [DONE]\n\n'); },
  };
}

function anthropicVoice(response: ServerResponse, model: string): Voice {
  const send = (type: string, data: object): void => { response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`); };
  let open = false;
  let stop = 'end_turn';
  send('message_start', { message: {
    id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  } });
  return {
    say: (text) => {
      if (!open) send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      open = true;
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
    },
    call: (id, name, args) => {
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id, name, input: {} } });
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: args } });
      open = true;
      stop = 'tool_use';
    },
    end: () => {
      if (open) send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
      send('message_stop', {});
      response.end();
    },
  };
}

function responsesVoice(response: ServerResponse, model: string): Voice {
  const send = (type: string, data: object): void => { response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`); };
  const id = `resp_${Date.now()}`;
  let text = '';
  const output: object[] = [];
  send('response.created', { response: { id, model, status: 'in_progress' } });
  return {
    say: (delta) => {
      if (text === '') send('response.output_item.added', { output_index: 0, item: { type: 'message', role: 'assistant', id: 'msg', content: [] } });
      text += delta;
      send('response.output_text.delta', { output_index: 0, content_index: 0, item_id: 'msg', delta });
    },
    call: (callId, name, args) => {
      const split = /^(.+)\/(.+)$/u.exec(name);
      const item = { type: 'function_call', id: `fc_${callId}`, call_id: callId, arguments: args, ...(split ? { namespace: split[1], name: split[2] } : { name }) };
      output.push(item);
      send('response.output_item.done', { output_index: 0, item });
    },
    end: () => {
      if (text) {
        const item = { type: 'message', role: 'assistant', id: 'msg', content: [{ type: 'output_text', text }] };
        output.push(item);
        send('response.output_item.done', { output_index: 0, item });
      }
      send('response.completed', { response: { id, model, status: 'completed', output, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
      response.end();
    },
  };
}

/** Some agents tell the model about the surroundings in the name of the user. Here that counts as part of the system prompt. */
const NOTE = /^(<system-reminder>|# Environment\n|<environment_context>|# AGENTS\.md|<user_instructions>|<permissions instructions>)/u;

function withoutNotes(message: Message): Message[] {
  const { role, content } = message;
  if (role !== 'user') return [message];
  const parts: Array<{ text?: string }> = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  const notes = parts.filter(({ text }) => text !== undefined && NOTE.test(text));
  if (notes.length === 0) return [message];
  const rest = parts.filter((part) => !notes.includes(part));
  return [{ role: 'system', content: notes }, ...(rest.length > 0 ? [{ role, content: rest }] : [])];
}

const asText = (content: unknown): string => typeof content === 'string' ? content : JSON.stringify(content).replaceAll('\\"', '"');

/**
 * A model that follows orders in the user's text: `CALL <tool> <json> END` calls that tool, `THEN CALL …` another
 * one after it, `TASK <command>` in the prompt of a subagent runs that command, `AGENT_ID` in it stands
 * for the subagent the first one started, `SLOW` streams for eight seconds,
 * everything else gets three short tokens. It speaks the chat, responses and messages interfaces.
 */
export async function startFakeModel({ shellTool = 'shell', shellArgument = 'command' } = {}): Promise<FakeModel> {
  const seen: string[] = [];
  const keys: string[] = [];
  const systems: string[] = [];
  const offered: string[][] = [];
  const models: string[] = [];
  const state = { refusing: false };
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      void (async () => {
        const path = new URL(request.url!, 'http://x').pathname;
        if (request.method === 'GET') {
          return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: ['fake', 'other'].map((id) => ({ id, type: 'model', display_name: id })) }));
        }
        if (path.endsWith('/count_tokens')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10}');
        keys.push(request.headers.authorization ?? '');
        const { model, messages: sent, tools } = askedOf(path, JSON.parse(body) as Body);
        // Some agents have a small model name the conversation, which offers no tools.
        if (tools.length === 0 && !path.endsWith('/completions')) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          const voice = path.endsWith('/messages') ? anthropicVoice(response, model) : responsesVoice(response, model);
          voice.say('{"title":"x"}');
          return void voice.end();
        }
        models.push(model);
        const [system, messages] = [true, false].map((wanted) => sent.flatMap(withoutNotes).filter(({ role }) => (role === 'system') === wanted)) as [Message[], Message[]];
        systems.push(JSON.stringify(system));
        offered.push(tools);
        const last = messages[messages.length - 1]!;
        const text = asText(last.content);
        seen.push(text);
        if (state.refusing) return void response.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"refused for now","type":"invalid_request_error"}}');
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const voice = path.endsWith('/messages') ? anthropicVoice(response, model)
          : path.endsWith('/responses') ? responsesVoice(response, model) : chatVoice(response);
        // What a subagent is told to do is part of an order itself, so it has a form of its own.
        const parts = Array.isArray(last.content) ? last.content.map((part: { text?: string }) => part.text ?? '') : [text];
        const task = parts.map((part) => /^(?:You are a subagent.*?|)TASK (.+)/su.exec(part)?.[1]?.split('\n', 1)[0]).find((found) => found !== undefined);
        // `… THEN CALL …` makes the second call once the first has answered.
        const order = messages.findLast(({ role }) => role === 'user');
        const then = last.role === 'tool' && messages.at(-2)?.role === 'assistant' && messages.at(-3) === order
          ? / THEN CALL (\S+) (\{.*?\}) END/su.exec(asText(order?.content))
          : null;
        const call = last.role !== 'user' ? then
          : task === undefined ? /CALL (\S+) (\{.*?\}) END/su.exec(text)
          : ['', shellTool, JSON.stringify({ [shellArgument]: task, ...(shellArgument === 'command' ? { description: 'task' } : {}) })];
        // A summary of the conversation has to follow the form it is asked for in.
        const template = /<template>\n(.*?)<\/template>/su.exec(text)?.[1];
        if (call) {
          voice.call(`call_${seen.length}_${Date.now()}`, call[1]!, call[2]!.replace('AGENT_ID', /"agent_id":"([^"]+)/u.exec(text)?.[1] ?? ''));
        } else if (template !== undefined) {
          voice.say(template);
        } else {
          const slow = text.includes('SLOW');
          for (let i = 0; i < (slow ? 40 : 3) && !response.destroyed; i += 1) {
            voice.say(`tok${i} `);
            if (slow) await new Promise((resolve) => { setTimeout(resolve, 200); });
          }
        }
        voice.end();
      })();
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    seen,
    keys,
    models,
    systems,
    offered,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  });
}

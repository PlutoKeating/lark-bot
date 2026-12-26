import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { log } from '../core/logger.js';

type JsonSchema = Record<string, unknown>;

export interface ToolCall {
  /** The conversation the agent called from; a subagent's calls count for the session it works for. */
  sessionId: string;
  /** Aborted when the agent no longer waits for the result. */
  signal: AbortSignal;
}

export interface ToolResult {
  ok: boolean;
  text: string;
}

/** One ability the bridge gives to an agent. */
export interface AgentTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  /** `args` match the required fields and top-level types of the schema. */
  run(args: Record<string, unknown>, call: ToolCall): Promise<ToolResult>;
}

export interface ToolServerDeps {
  /** Shown to the agent together with the tools. */
  instructions: string;
  tools: readonly AgentTool[];
  /** Which session a call came from, read from the metadata the agent adds to it. */
  sessionOf(meta: Record<string, unknown>): string | undefined;
  /** Test override: how often a waiting call shows that it is alive. */
  heartbeatMs?: number;
}

interface RpcRequest {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
}

const MAX_BODY_BYTES = 1_000_000;
const HEARTBEAT_MS = 15_000;
const LATEST_PROTOCOL = '2025-11-25';

/**
 * The bridge's own tools for the agent (send a file, start a task, change a setting), served as an MCP
 * server (Model Context Protocol, the common way to give tools to coding agents) over loopback HTTP.
 */
export class ToolServer {
  readonly token = randomBytes(24).toString('base64url');
  url: string | undefined;
  private server: Server | undefined;
  /** An agent connects once per project, and every connection counts its calls from the same number. */
  private readonly running = new Map<string, AbortController>();

  constructor(private readonly deps: ToolServerDeps) {}

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        log.fail('tools', error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.server = server;
    this.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/mcp`;
  }

  async stop(): Promise<void> {
    const { server } = this;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.authorized(request)) return void response.writeHead(401).end();
    // No stream of its own: everything the server has to say answers a request.
    if (request.method !== 'POST') return void response.writeHead(405, { allow: 'POST' }).end();
    const body = await readBody(request);
    if (body === undefined) return void response.writeHead(413).end();
    const connection = String(request.headers['mcp-session-id']);
    const message = JSON.parse(body) as RpcRequest;
    if (message.id === undefined) {
      if (message.method === 'notifications/cancelled') this.running.get(`${connection}:${String(message.params?.requestId)}`)?.abort();
      return void response.writeHead(202).end();
    }
    const { id, method, params = {} } = message;
    if (method === 'tools/call') {
      // An agent that does not name the session in a call gets an address of its own for each: `/mcp/<session>`.
      const session = request.url?.split('/')[2] ?? this.deps.sessionOf((params._meta ?? {}) as Record<string, unknown>);
      return this.call(`${connection}:${String(id)}`, id, params, session, response);
    }
    const result = method === 'initialize'
      ? {
          protocolVersion: params.protocolVersion ?? LATEST_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'lark-bot', version: '1' },
          instructions: this.deps.instructions,
        }
      : method === 'tools/list'
        ? { tools: this.deps.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
        : method === 'ping' ? {} : undefined;
    response.writeHead(200, {
      'content-type': 'application/json',
      ...(method === 'initialize' ? { 'mcp-session-id': randomUUID() } : {}),
    }).end(JSON.stringify(result === undefined
      ? { jsonrpc: '2.0', id, error: { code: -32601, message: `unknown method: ${String(method)}` } }
      : { jsonrpc: '2.0', id, result }));
  }

  /** A person may take hours to answer, so the reply is a stream that shows signs of life. */
  private async call(key: string, id: string | number, params: Record<string, unknown>, sessionId: string | undefined, response: ServerResponse): Promise<void> {
    const controller = new AbortController();
    this.running.set(key, controller);
    response.once('close', () => controller.abort());
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.flushHeaders();
    const heartbeat = setInterval(() => response.write(': waiting\n\n'), this.deps.heartbeatMs ?? HEARTBEAT_MS);
    const { ok, text } = await this.run(params, sessionId, controller.signal)
      .catch((error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }));
    clearInterval(heartbeat);
    this.running.delete(key);
    if (response.destroyed) return;
    const result = { content: [{ type: 'text', text }], isError: !ok };
    response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
  }

  private async run(params: Record<string, unknown>, sessionId: string | undefined, signal: AbortSignal): Promise<ToolResult> {
    const tool = this.deps.tools.find(({ name }) => name === params.name);
    if (tool === undefined) return { ok: false, text: `unknown tool: ${String(params.name)}` };
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const problem = argumentProblem(tool.inputSchema, args);
    if (problem !== undefined) return { ok: false, text: problem };
    if (sessionId === undefined) return { ok: false, text: 'this call does not say which session it belongs to' };
    return tool.run(args, { sessionId, signal });
  }

  private authorized(request: IncomingMessage): boolean {
    const given = Buffer.from(request.headers.authorization ?? '');
    const expected = Buffer.from(`Bearer ${this.token}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}

/** Models do send incomplete calls; say what is missing so they can correct it. */
function argumentProblem(schema: JsonSchema, args: Record<string, unknown>): string | undefined {
  const properties = schema.properties as Record<string, { type: string; enum?: unknown[] }>;
  for (const name of (schema.required ?? []) as string[]) {
    const value = args[name];
    if (value === undefined || value === '' || (typeof value === 'string' && value.trim() === '')) return `${name} is required`;
  }
  for (const [name, value] of Object.entries(args)) {
    const property = properties[name];
    if (property === undefined) return `unknown argument: ${name}`;
    const matches = property.type === 'array'
      ? Array.isArray(value) && value.every((item) => typeof item === 'string')
      : typeof value === property.type;
    if (!matches) return `${name} must be ${property.type === 'array' ? 'a list of strings' : `a ${property.type}`}`;
    if (property.enum && !property.enum.includes(value)) return `${name} must be one of: ${property.enum.join(', ')}`;
  }
  return undefined;
}

async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

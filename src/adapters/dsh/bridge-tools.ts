import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-system-prompt';
import type {} from '@deepseek-ai/dsh-tools';
import type { McpEndpoint } from '../types.js';
import { SESSION_META } from './sdk-extension.js';

interface ToolList {
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
}

interface CallResult {
  content: Array<{ type: string; text: string }>;
  isError: boolean;
}

const PROTOCOL = '2025-11-25';

/**
 * Gives the model the tools of the bot, as `lark_<tool>`. dsh's own MCP client does not say which session a call
 * comes from, and gives up on a tool that waits for a person.
 */
export async function offerBridgeTools(ctx: Context, endpoint: McpEndpoint): Promise<void> {
  const { instructions } = await request<{ instructions: string }>(endpoint, 'initialize', {
    protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'dsh', version: '1' },
  });
  ctx.systemPrompt.section({
    name: 'lark-bot', order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'), text: instructions, interpolate: false,
  });
  const { tools } = await request<ToolList>(endpoint, 'tools/list', {});
  for (const { name, description, inputSchema } of tools) {
    ctx.tools.register({
      name: `lark_${name}`,
      description,
      parameters: inputSchema,
      output: {
        schema: { type: 'string' },
        render: (_args, text) => [{ type: 'text', text: String(text) }],
      },
      async execute(args, { agent, signal }) {
        const { content, isError } = await request<CallResult>(endpoint, 'tools/call', {
          name, arguments: args, _meta: { [SESSION_META]: String(agent!.session.id) },
        }, signal);
        const text = content.map((block) => block.text).join('\n');
        if (isError) throw new Error(text);
        return text;
      },
    });
  }
}

/** One MCP request over HTTP. Hanging up is how a caller says that it no longer waits. */
async function request<T>({ url, token }: McpEndpoint, method: string, params: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`the tools of lark-bot answered ${String(response.status)}`);
  const body = await response.text();
  const message = response.headers.get('content-type')!.startsWith('text/event-stream')
    ? body.split('\n').find((line) => line.startsWith('data: '))!.slice('data: '.length)
    : body;
  const { result, error } = JSON.parse(message) as { result: T; error?: { message: string } };
  if (error !== undefined) throw new Error(error.message);
  return result;
}

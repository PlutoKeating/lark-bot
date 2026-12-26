import { truncateUtf8Safe } from '../config/security.js';

export interface CarriedMessage {
  role: 'user' | 'assistant';
  content: string;
}

const MAX_MESSAGES = 12;
const MAX_MESSAGE_BYTES = 2_000;
const MAX_TOTAL_BYTES = 12_000;

function clipped(content: string): string {
  return Buffer.byteLength(content, 'utf8') > MAX_MESSAGE_BYTES
    ? `${truncateUtf8Safe(content, MAX_MESSAGE_BYTES)} […]`
    : content;
}

/**
 * What an agent that does not know the conversation needs to go on with it: the latest messages, the newest kept
 * first when there is not room for all. Undefined for a conversation without any.
 */
export function carryOver(history: readonly CarriedMessage[]): string | undefined {
  const lines: string[] = [];
  let bytes = 0;
  for (const { role, content } of history.slice(-MAX_MESSAGES).reverse()) {
    const line = `${role === 'user' ? 'User' : 'Assistant'}: ${clipped(content)}`;
    bytes += Buffer.byteLength(line, 'utf8');
    if (bytes > MAX_TOTAL_BYTES) break;
    lines.unshift(line);
  }
  if (lines.length === 0) return undefined;
  const heading = lines.length < history.length ? '[The latest messages of this conversation]' : '[This conversation so far]';
  return [heading, ...lines].join('\n\n');
}

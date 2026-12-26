export interface OpenCodeEvent {
  type: string;
  /** The project it is about. */
  location?: { directory: string };
  data: Record<string, unknown>;
}

export class OpenCodeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 30_000;

/** The part of the OpenCode V2 HTTP API the bridge uses. */
/** It took a request and never came back to it. */
export class Unresponsive extends Error {
  constructor() {
    super('OpenCode 没有反应 / OpenCode did not respond');
  }
}

export class OpenCodeClient {
  private readonly authorization: string;

  constructor(private readonly url: string, password: string) {
    this.authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  }

  async request<T>(method: string, path: string, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const response = await fetch(this.url + path, {
      method,
      headers: {
        authorization: this.authorization,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(unresponsive);
    const text = await response.text().catch(unresponsive);
    if (!response.ok) throw new OpenCodeError(response.status, errorText(text) ?? `opencode answered ${response.status}`);
    if (text === '') return undefined as T;
    const value = JSON.parse(text) as { data?: unknown };
    return ('data' in value ? value.data : value) as T;
  }

  /** Events of every session on this server, until the connection ends. */
  async *events(signal: AbortSignal): AsyncGenerator<OpenCodeEvent> {
    const response = await fetch(`${this.url}/api/event`, { headers: { authorization: this.authorization }, signal });
    if (!response.ok || response.body === null) throw new OpenCodeError(response.status, 'opencode refused the event stream');
    const decoder = new TextDecoder();
    let buffer = '';
    const reader = response.body.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      buffer += decoder.decode(read.value, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const data = buffer.slice(0, end).split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        buffer = buffer.slice(end + 2);
        if (data !== '') yield JSON.parse(data) as OpenCodeEvent;
      }
    }
  }
}

function errorText(body: string): string | undefined {
  try {
    const { message } = JSON.parse(body) as { message?: unknown };
    return typeof message === 'string' ? message : undefined;
  } catch {
    return undefined;
  }
}

function unresponsive(error: Error): never {
  throw error.name === 'TimeoutError' ? new Unresponsive() : error;
}

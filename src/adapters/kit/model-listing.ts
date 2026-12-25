/** One provider that does not answer must not hide the others. */
const LISTING_TIMEOUT_MS = 10_000;

export type ListingProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages';

/** The reason ends up in logs and chats, so an address loses the password written into it. */
function reasonOf(error: unknown): string {
  const { message, cause } = error as Error;
  return (cause instanceof Error ? cause.message : message).replaceAll(/\/\/[^/@\s]+@/g, '//');
}

/** The ids of the models an address offers this key right now. Throws with a reason people can act on. */
export async function readModels(baseURL: string, protocol: ListingProtocol, key: string): Promise<string[]> {
  const headers: Record<string, string> = protocol === 'anthropic-messages'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${key}` };
  const query = protocol === 'anthropic-messages' ? '?limit=1000' : '';
  let response: Response;
  try {
    response = await fetch(`${baseURL.replace(/\/+$/, '')}/models${query}`, { headers, signal: AbortSignal.timeout(LISTING_TIMEOUT_MS) });
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') throw new Error(`no answer within ${String(LISTING_TIMEOUT_MS / 1000)} seconds`);
    throw new Error(reasonOf(error));
  }
  if (response.status === 401 || response.status === 403) throw new Error(`HTTP ${String(response.status)}, check the API key`);
  if (!response.ok) throw new Error(`HTTP ${String(response.status)} from ${new URL(baseURL).host}`);
  const body = await response.json().catch(() => undefined) as { data?: unknown } | undefined;
  if (!Array.isArray(body?.data)) throw new Error(`${new URL(baseURL).host} does not list its models`);
  return body.data.flatMap((model: unknown) => {
    const id = (model as { id?: unknown } | null)?.id;
    return typeof id === 'string' && id.length > 0 ? [id] : [];
  });
}

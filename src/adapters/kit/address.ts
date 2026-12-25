/**
 * Agents build request URLs by appending the API operation path to the configured address
 * (e.g. `${baseURL}/chat/completions`). People routinely paste the full endpoint from the
 * documentation of a gateway, which would double the path and answer 404, so it is trimmed here.
 */
const API_OPERATION_SUFFIXES = ['/chat/completions', '/responses', '/messages'];

function stripApiOperationSuffix(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  for (const suffix of API_OPERATION_SUFFIXES) {
    if (trimmed.endsWith(suffix)) {
      return trimmed.slice(0, trimmed.length - suffix.length).replace(/\/+$/, '');
    }
  }
  return trimmed;
}

function parseBaseUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`baseURL 不是合法 URL：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseURL 仅支持 http/https：${url}`);
  }
  if (parsed.username || parsed.password) throw new Error('地址里不能带账号或密码，请把密钥填在安全表单里');
  return parsed;
}

/**
 * Normalize the address of an OpenAI-compatible gateway. A bare origin is completed with `/v1`, the
 * versioned route most gateways use; a path of its own is kept. Throws when it is no http(s) address.
 */
export function normalizeBaseUrl(url: string): string {
  const parsed = parseBaseUrl(url);
  parsed.pathname = stripApiOperationSuffix(parsed.pathname) || '/v1';
  return parsed.toString();
}

/** The same for an official API that serves chat at the bare root: an empty path stays empty, without a trailing slash. */
export function normalizeRootBaseUrl(url: string): string {
  const parsed = parseBaseUrl(url);
  const pathname = stripApiOperationSuffix(parsed.pathname);
  if (pathname === '') return parsed.origin;
  parsed.pathname = pathname;
  return parsed.toString();
}

export const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9._-]*$/;

/** A provider id for an address: readable, and unique among `taken`. */
export function idForAddress(baseURL: string, taken: readonly string[]): string {
  const host = new URL(baseURL).hostname.replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/^-|-$/g, '');
  const id = PROVIDER_ID_PATTERN.test(host) ? host : `gateway-${host}`;
  for (let suffix = 1; ; suffix += 1) {
    const candidate = suffix === 1 ? id : `${id}-${String(suffix)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

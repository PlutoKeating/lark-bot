import { realpathSync, lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const REDACTED = '[redacted]';

const SECRET_PATTERNS: readonly { label: string; pattern: RegExp; keyed: boolean }[] = [
  { label: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, keyed: false },
  { label: 'sk-key', pattern: /\bsk-[A-Za-z0-9_-]{8,}/g, keyed: false },
  // The value needs a digit: `password: required` in a sentence or a type is no secret.
  { label: 'named-secret', pattern: /([\w-]{0,40}(?:password|passwd|secret|token)|密码|密钥)["'`*]{0,3}\s{0,5}[=:：]\s{0,5}["'`*]{0,3}(?=[A-Za-z._~+/=!@#%^&*-]{0,200}\d)[A-Za-z0-9._~+/=!@#%^&*-]{8,}/gi, keyed: true },
  { label: 'api-key', pattern: /\b(api[_-]?key)\s*[=:]\s*["']?[A-Za-z0-9._~+/=-]{8,}/gi, keyed: true },
];

/** Redact common secret shapes (Bearer / sk- / api_key=… / password=…) from free text. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const { pattern, keyed } of SECRET_PATTERNS) {
    result = keyed
      ? result.replace(pattern, (_match, keyName: string) => `${keyName}=${REDACTED}`)
      : result.replace(pattern, REDACTED);
  }
  return result;
}

/** Redact email-shaped values, including SSH Git user@host syntax, for message audit. */
export function redactEmails(text: string): string {
  return text.replace(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu,
    '[redacted-email]',
  );
}

/**
 * Where a path really leads, also when its last parts do not exist yet. Throws
 * when that cannot be known, for example behind a link to nowhere.
 */
function realLocation(path: string): string {
  const parent = dirname(path);
  // lstat sees a dangling link that realpath reports like a missing file.
  if (parent === path || lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  return join(realLocation(parent), basename(path));
}

/** Whether `candidate` is `root` or lies below it once all links are followed. */
export function isPathWithin(root: string, candidate: string): boolean {
  let way: string;
  try {
    way = relative(realLocation(resolve(root)), realLocation(resolve(candidate)));
  } catch {
    return false;
  }
  return !isAbsolute(way) && way.split(sep)[0] !== '..';
}

/**
 * Truncate text to `maxBytes` UTF-8 without splitting a multi-byte sequence
 * or a UTF-16 surrogate pair.
 */
export function truncateUtf8Safe(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let slice = text.slice(0, maxBytes);
  while (Buffer.byteLength(slice, 'utf8') > maxBytes && slice.length > 0) {
    slice = slice.slice(0, -1);
  }
  const code = slice.charCodeAt(slice.length - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    slice = slice.slice(0, -1);
  }
  return slice;
}

/** Reject stale events (e.g. replayed/duplicated IM messages). */
export function isEventFresh(
  timestampMs: number | undefined,
  windowMs: number,
  now: number = Date.now(),
): boolean {
  if (timestampMs === undefined) return true;
  return now - timestampMs <= windowMs;
}

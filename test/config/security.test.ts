import { mkdir, symlink, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isEventFresh,
  isPathWithin,
  redactEmails,
  redactSecrets,
  truncateUtf8Safe,
} from '../../src/config/security.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('redactSecrets', () => {
  it('redacts bearer tokens, provider keys and api_key assignments', () => {
    expect(redactSecrets('Authorization: Bearer abc.def-gh_ij')).toBe(
      'Authorization: [redacted]',
    );
    expect(redactSecrets('key=sk-abcdef1234567890abcdef')).toBe('key=[redacted]');
    expect(redactSecrets('api_key=super-secret-value-12345')).toBe(
      'api_key=[redacted]',
    );
  });

  it('leaves ordinary text untouched', () => {
    expect(redactSecrets('run the tests please')).toBe('run the tests please');
  });
});

describe('redactEmails', () => {
  it('redacts ordinary and SSH-shaped email values', () => {
    expect(redactEmails('mail user@example.com; clone git@github.com:org/repo.git'))
      .toBe('mail [redacted-email]; clone [redacted-email]:org/repo.git');
  });
});

describe('isPathWithin', () => {
  /** `inside/` and `outside/` side by side, with links from the first. */
  async function folders(): Promise<(...parts: string[]) => string> {
    const base = await mkdtemp(join(tmpdir(), 'hailit-paths-'));
    tempDirs.push(base);
    const at = (...parts: string[]): string => join(base, ...parts);
    const link = (target: string, name: string): Promise<void> => symlink(target, name, 'junction');
    await Promise.all(['inside', 'outside'].map((name) => mkdir(at(name))));
    await writeFile(at('outside', 'file'), '');
    await link(at('inside'), at('other-name'));
    await link(at('outside'), at('inside', 'way-out'));
    await link(at('nowhere'), at('inside', 'broken'));
    return at;
  }

  it.each([
    ['the folder itself', ['inside'], true],
    ['something not created yet', ['inside', 'new', 'file'], true],
    ['a name that only starts with dots', ['inside', '..notes'], true],
    ['another name of the folder', ['other-name', 'new', 'file'], true],
    ['the folder next to it', ['inside', '..', 'outside'], false],
    ['the folder above', ['.'], false],
    ['a file behind a link that leads out', ['inside', 'way-out', 'file'], false],
    ['a new file behind that link', ['inside', 'way-out', 'new'], false],
    ['a link that leads nowhere', ['inside', 'broken', 'new'], false],
  ])('%s', async (_what, parts, within) => {
    const at = await folders();
    expect(isPathWithin(at('inside'), at(...parts))).toBe(within);
  });
});

describe('truncateUtf8Safe', () => {
  it('truncates by bytes without splitting a character', () => {
    const text = '你好，世界！hello';
    const cut = truncateUtf8Safe(text, 6);
    expect(Buffer.byteLength(cut, 'utf8')).toBeLessThanOrEqual(6);
    expect([...cut].every((char) => !isSurrogateSplit(cut, char))).toBe(true);
  });

  it('returns the input when it already fits', () => {
    expect(truncateUtf8Safe('abc', 100)).toBe('abc');
  });
});

function isSurrogateSplit(text: string, char: string): boolean {
  const index = text.indexOf(char);
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdfff;
}

describe('isEventFresh', () => {
  it('rejects stale events and accepts fresh ones', () => {
    const now = 1_000_000;
    expect(isEventFresh(now - 5_000, 10_000, now)).toBe(true);
    expect(isEventFresh(now - 60_000, 10_000, now)).toBe(false);
    expect(isEventFresh(undefined, 10_000, now)).toBe(true);
  });
});

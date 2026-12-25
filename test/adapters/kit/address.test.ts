import { describe, expect, it } from 'vitest';
import { normalizeBaseUrl, normalizeRootBaseUrl } from '../../../src/adapters/kit/address.js';

describe('provider addresses', () => {
  it('normalizes base URLs: bare origin to /v1, full API endpoints trimmed', async () => {
    expect(normalizeBaseUrl('https://www.kingapi.xyz')).toBe('https://www.kingapi.xyz/v1');
    expect(normalizeBaseUrl('https://kingapi.xyz/')).toBe('https://kingapi.xyz/v1');
    expect(normalizeBaseUrl('https://kingapi.xyz/v1/chat/completions')).toBe(
      'https://kingapi.xyz/v1',
    );
    expect(normalizeBaseUrl('https://kingapi.xyz/chat/completions')).toBe(
      'https://kingapi.xyz/v1',
    );
    expect(normalizeBaseUrl('https://gateway.example/v1/messages')).toBe(
      'https://gateway.example/v1',
    );
    expect(normalizeBaseUrl('https://gateway.example/v1/responses')).toBe(
      'https://gateway.example/v1',
    );
    expect(normalizeBaseUrl('https://gateway.example/v1')).toBe('https://gateway.example/v1');
    expect(() => normalizeBaseUrl('not a url')).toThrow(/不是合法 URL/);
    expect(() => normalizeBaseUrl('https://user:pass@gateway.example')).toThrow(/不能带账号或密码/);
  });

  it('normalizes an official root address without forcing /v1', async () => {
    expect(normalizeRootBaseUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com');
    expect(normalizeRootBaseUrl('https://api.deepseek.com/v1/chat/completions')).toBe(
      'https://api.deepseek.com/v1',
    );
    expect(normalizeRootBaseUrl('https://api.deepseek.com/chat/completions')).toBe(
      'https://api.deepseek.com',
    );
    expect(() => normalizeRootBaseUrl('not a url')).toThrow(/不是合法 URL/);
  });
});

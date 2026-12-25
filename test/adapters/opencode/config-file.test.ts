import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OpenCodeConfigFile } from '../../../src/adapters/opencode/config-file.js';

describe('the configuration file of OpenCode', () => {
  let home: string;
  let directory: string;
  let config: OpenCodeConfigFile;
  const path = (name = 'opencode.jsonc') => join(directory, name);
  const write = (text: string, name?: string) => writeFileSync(path(name), text, { mode: 0o640 });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'lark-bot-config-'));
    directory = join(home, 'opencode');
    mkdirSync(directory);
    config = new OpenCodeConfigFile({ XDG_CONFIG_HOME: home });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('starts a file of its own, readable by nobody else', async () => {
    await config.updateProvider('mine', { name: 'Mine', package: 'aisdk:@ai-sdk/openai-compatible', baseURL: 'https://m.example/v1' });
    await config.setModel('mine', 'vision', { input: ['text', 'image'] });
    expect(config.providers().get('mine')).toMatchObject({ name: 'Mine', baseURL: 'https://m.example/v1', models: { vision: { capabilities: { input: ['text', 'image'] } } } });
    expect(statSync(path('opencode.json')).mode & 0o777).toBe(0o600);
  });

  it('changes only what it was asked to: comments, order, permissions and links stay', async () => {
    const real = join(home, 'dotfiles.jsonc');
    writeFileSync(real, '{\n  // chosen by hand\n  "theme": "dark",\n  "providers": { "a": { "settings": { "baseURL": "https://a.example", "timeout": 5 } } },\n}\n', { mode: 0o640 });
    symlinkSync(real, path());
    await config.updateProvider('a', { baseURL: 'https://b.example' });
    await config.setDefaultModel('a/m');
    const text = readFileSync(real, 'utf8');
    expect(text).toContain('// chosen by hand');
    expect(text).toContain('"timeout": 5');
    expect(config.providers().get('a')?.baseURL).toBe('https://b.example');
    expect(config.defaultModel()).toBe('a/m');
    expect(lstatSync(path()).isSymbolicLink()).toBe(true);
    expect(statSync(real).mode & 0o777).toBe(0o640);
  });

  it('keeps a provider in the words and the file it is written in', async () => {
    write('{"model":"old/x"}');
    write('{"provider":{"old":{"npm":"@ai-sdk/anthropic","options":{"baseURL":"https://o.example"},"models":{"x":{}}}}}', 'opencode.json');
    await config.updateProvider('old', { name: 'Old', baseURL: 'https://n.example' });
    await config.setModel('old', 'y', { input: ['text'] });
    await config.removeModel('old', 'x');
    const written = JSON.parse(readFileSync(path('opencode.json'), 'utf8')) as Record<string, unknown>;
    expect(written).toEqual({ provider: { old: {
      npm: '@ai-sdk/anthropic', name: 'Old', options: { baseURL: 'https://n.example' },
      models: { y: { modalities: { input: ['text'], output: ['text'] }, tool_call: true } },
    } } });
    await config.setDefaultModel('old/y');
    expect(readFileSync(path(), 'utf8')).toContain('old/y');
    await config.removeProvider('old');
    expect(config.providers().size).toBe(0);
  });

  it('refuses to touch a file with a mistake in it', async () => {
    write('{ "model": ');
    expect(() => config.providers()).toThrow('语法错误');
    await expect(config.setDefaultModel('a/b')).rejects.toThrow('语法错误');
    expect(readFileSync(path(), 'utf8')).toBe('{ "model": ');
  });
});

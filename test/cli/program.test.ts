import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildProgram, isDirectInvocation } from '../../src/cli.js';

describe('buildProgram', () => {
  it('registers the expected top-level commands', () => {
    const program = buildProgram();

    expect(program.name()).toBe('lark-bot');
    const names = program.commands.map((command) => command.name());
    expect(names).toEqual(expect.arrayContaining(['setup', 'start', 'upgrade', 'doctor', 'service', 'guardian', 'bot']));
  });

  it('keeps the option of the background service out of the help', () => {
    const start = buildProgram().commands.find((command) => command.name() === 'start')!;
    expect(start.helpInformation()).not.toContain('--env-file');
    expect(start.options.map(({ long }) => long)).toContain('--env-file');
  });

  it('registers guardian subcommands', () => {
    const program = buildProgram();
    const guardian = program.commands.find((command) => command.name() === 'guardian');
    const subcommands = guardian?.commands.map((command) => command.name()) ?? [];
    expect(subcommands).toEqual(
      expect.arrayContaining(['run', 'install', 'uninstall', 'status']),
    );
  });

  it('keeps the commands other processes run out of the help', () => {
    const program = buildProgram();
    for (const name of ['service-supervise', 'guardian-update-worker']) {
      const command = program.commands.find((entry) => entry.name() === name);
      expect((command as unknown as { _hidden: boolean })._hidden).toBe(true);
    }
  });

  it('registers multi-bot lifecycle subcommands', () => {
    const program = buildProgram();
    const bot = program.commands.find((command) => command.name() === 'bot');
    const subcommands = bot?.commands.map((command) => command.name()) ?? [];
    expect(subcommands).toEqual(expect.arrayContaining(['add', 'list', 'status', 'remove']));
  });
});

describe('isDirectInvocation', () => {
  it('matches when the entry is the module itself, otherwise false', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-bot-entry-'));
    const file = join(dir, 'cli.js');
    await writeFile(file, '');
    try {
      expect(isDirectInvocation(file, pathToFileURL(file).href)).toBe(true);
      expect(isDirectInvocation(join(dir, 'bin.js'), pathToFileURL(file).href)).toBe(false);
      expect(isDirectInvocation(undefined, pathToFileURL(file).href)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

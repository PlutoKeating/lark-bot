import { describe, expect, it } from 'vitest';
import { toolRisk } from '../../src/policy/tool-policy.js';

const bash = (args: unknown) => toolRisk({ name: 'bash', arguments: args });

describe('the risk of a tool call', () => {
  it('is low for simple read-only inspections, in every shape agents send them', () => {
    for (const command of [
      'date', '/usr/bin/date +%F', 'pwd', 'id', 'uname', 'whoami', 'git status --short', 'git log -5 --oneline',
      'git diff --check', 'git branch --show-current', 'git remote -v',
    ]) expect(bash({ command }), command).toBe('low');
    for (const args of [
      { command: 'date', description: 'Run date command' },
      { command: 'pwd', description: 'Inspect the working directory', workdir: '/tmp' },
      JSON.stringify({ command: 'git status --short', description: 'Inspect changes' }),
      { command: 'whoami', description: 'Inspect identity', run_in_background: false },
    ]) expect(bash(args)).toBe('low');
    expect(toolRisk({ name: 'read', arguments: { path: 'a.ts' } })).toBe('low');
    expect(toolRisk({ name: 'lark_request_plan_approval', arguments: {} })).toBe('low');
  });

  it('is high for mutating, compound, redirected, and unknown shell commands', () => {
    for (const command of [
      'rm -rf build', 'git push fork HEAD', 'date; rm file', 'pwd > location.txt', 'echo $(rm file)', 'node script.mjs',
      'date --set=tomorrow', 'rg --pre=./transform pattern', 'find build -delete', 'tail -f app.log',
      'git diff --output=changes.patch', 'git branch new-branch', 'git remote set-url origin example.invalid/repo', './date',
    ]) expect(bash({ command }), command).toBe('high');
  });

  it('is high for a git command the shell or git itself would read differently', () => {
    for (const command of [
      "git log -1 --format=%x41 '--output=/tmp/x'", 'git log "--output=x"', 'git log --out\\put=x', 'git log {--output=x,}',
      'git diff --outpu=x', 'git diff $X', 'git log --ext', 'git diff --no-ind a b',
    ]) expect(bash({ command }), command).toBe('high');
    expect(bash({ command: 'git log --oneline --no-merges' })).toBe('low');
  });

  it('leaves the tools of an MCP server to a person, without a plan, except the memory of the agent', () => {
    const risk = (mcpServer: string, name: string) => toolRisk({ name, arguments: {}, mcpServer });
    expect(risk('github', 'github_create_issue')).toBeUndefined();
    expect(risk('github', 'gleanit_recall')).toBeUndefined();
    expect(risk('files', 'files_delete_file')).toBe('high');
    expect(risk('files', 'mcp__files__deleteFile')).toBe('high');
    expect(risk('gleanit', 'mcp__gleanit__recall')).toBe('personal');
  });

  it('is high for file-content readers and external path discovery', () => {
    for (const command of [
      'cat /proc/self/environ', 'cat ~/.lark-bot/config.json', 'grep -r password ~', 'find / -name id_rsa', 'tail -c 100000 ~/.bash_history',
    ]) expect(bash({ command }), command).toBe('high');
  });

  it('is high for background, escalation, and unknown shell arguments', () => {
    for (const args of [
      { command: 'date', run_in_background: true },
      { command: 'pwd', sandbox_permissions: 'require_escalated' },
      { command: 'git status', stdin: 'unexpected' },
    ]) expect(bash(args)).toBe('high');
  });

  it('follows what the agent itself says about a call', () => {
    const presented = (view: object) => toolRisk({ name: 'custom', arguments: {}, definition: { presentCall: () => view } });
    expect(presented({ kind: 'edit' })).toBe('high');
    expect(presented({ card: 'terminal' })).toBe('high');
    expect(presented({ kind: 'read' })).toBe('low');
  });
});

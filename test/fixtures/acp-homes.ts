import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { vi } from 'vitest';

/** The settings and sign-ins of whoever runs the tests stay out of them. */
function clearOf(pattern: RegExp): void {
  for (const name of Object.keys(process.env)) if (pattern.test(name)) vi.stubEnv(name, undefined);
}

/** Gives `claude` a home of its own under `root` whose model is the fake one. */
export async function useClaudeHome(root: string, modelUrl: string): Promise<void> {
  const config = join(root, 'home', '.claude');
  await mkdir(config, { recursive: true });
  await writeFile(join(config, 'settings.json'), JSON.stringify({
    model: 'sonnet', permissions: { defaultMode: 'default', allow: ['Read'], ask: ['Bash'] },
  }));
  await writeFile(join(root, 'home', '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }));
  clearOf(/^(CLAUDE|ANTHROPIC|MCP_)/u);
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('ANTHROPIC_BASE_URL', modelUrl.replace(/\/v1$/u, ''));
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-api03-fake');
  vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
}

/** Gives `codex` a home of its own under `root` whose model is the fake one. */
export async function useCodexHome(root: string, modelUrl: string): Promise<void> {
  const config = join(root, 'home', '.codex');
  await mkdir(config, { recursive: true });
  await writeFile(join(config, 'config.toml'), `model = "gpt-5.5"
model_provider = "fake"
approval_policy = "on-request"
sandbox_mode = "workspace-write"
check_for_update_on_startup = false

[features]
default_mode_request_user_input = true

[model_providers.fake]
name = "Fake"
base_url = "${modelUrl}"
wire_api = "responses"

[projects."${join(root, 'a')}"]
trust_level = "trusted"
`);
  await mkdir(join(config, 'rules'));
  await writeFile(join(config, 'rules', 'default.rules'), ['from-shell', 'from-subagent']
    .map((word) => `prefix_rule(pattern = ["echo", "${word}"], decision = "prompt")\n`).join(''));
  clearOf(/^(CODEX|OPENAI)/u);
  vi.stubEnv('HOME', join(root, 'home'));
}

/** Ends the connector this process started, together with the agent behind it. */
export async function killConnector(): Promise<void> {
  const children = await promisify(execFile)('pgrep', ['-P', String(process.pid), '-f', 'acp']);
  for (const pid of children.stdout.trim().split('\n')) process.kill(Number(pid), 'SIGKILL');
}

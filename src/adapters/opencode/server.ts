import { randomBytes } from 'node:crypto';
import { type ChildProcess } from 'node:child_process';
import spawn from 'cross-spawn';

const START_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 5_000;

/** Where the agent finds the bridge's own tools. Its environment is no place for the token: commands can see it. */
export interface McpAccess {
  url: string;
  authorizationFile: string;
}

export interface OpenCodeServerOptions {
  command: string;
  env: NodeJS.ProcessEnv;
  mcp: McpAccess | undefined;
  /** Settings that would otherwise come from the user's own configuration. */
  config?: Readonly<Record<string, unknown>>;
}

export interface OpenCodeServer {
  readonly url: string;
  readonly password: string;
  readonly exited: Promise<void>;
  stop(): Promise<void>;
}

/** Name of the MCP server; the agent sees its tools as `lark_<tool>`. */
export const MCP_SERVER = 'lark';

/** A person may take hours to answer a question or approve a change. */
const MCP_CALL_TIMEOUT_MS = 24 * 60 * 60_000;

/**
 * Permissions are decided in the chat. A plugin such as Ultra Code's can approve on its own what should be asked;
 * this makes OpenCode ask all the same.
 */
const POLICIES = [{ action: 'experimental.tool.auto', resource: '*', effect: 'deny' }];

/** Added on top of the user's own configuration for this process only; no file changes. */
function configContent({ mcp, config }: OpenCodeServerOptions): string {
  return JSON.stringify({ ...config, policies: POLICIES, ...(mcp === undefined ? {} : {
    mcp: {
      servers: {
        [MCP_SERVER]: {
          type: 'remote',
          url: mcp.url,
          headers: { authorization: `{file:${mcp.authorizationFile.replaceAll('\\', '/')}}` },
          oauth: false,
          // The model sees each tool by name, and people see which one it uses.
          codemode: false,
          timeout: { execution: MCP_CALL_TIMEOUT_MS },
        },
      },
    },
  }) });
}

/**
 * Start `opencode serve` on a free loopback port and wait until it listens. With `--stdio` it takes the password
 * out of its environment before any command runs, tells its address as JSON and ends together with the bot.
 */
export function startServer(options: OpenCodeServerOptions): Promise<OpenCodeServer> {
  const password = randomBytes(24).toString('base64url');
  const child: ChildProcess = spawn(options.command, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'], {
    env: {
      ...options.env,
      OPENCODE_PASSWORD: password,
      OPENCODE_CONFIG_CONTENT: configContent(options),
      // A running bot must not have its agent replaced underneath it.
      OPENCODE_DISABLE_AUTOUPDATE: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    await exited;
    clearTimeout(timer);
  };
  return new Promise((resolve, reject) => {
    let output = '';
    const fail = (reason: string): void => {
      clearTimeout(timer);
      void stop();
      const detail = output.replaceAll(password, '***').trim().slice(-600);
      reject(new Error(detail ? `${reason}: ${detail}` : reason));
    };
    const timer = setTimeout(() => fail('opencode did not start in time'), START_TIMEOUT_MS);
    const read = (chunk: Buffer): void => {
      output = (output + chunk.toString()).slice(-8_000);
      const ready = output.split('\n').find((line) => line.startsWith('{"url":'));
      if (ready === undefined || !ready.endsWith('}')) return;
      const { url } = JSON.parse(ready) as { url: string };
      clearTimeout(timer);
      child.stdout?.off('data', read).resume();
      child.stderr?.off('data', read).resume();
      resolve({ url, password, exited, stop });
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('error', (error) => fail(error.message));
    child.once('exit', (code) => fail(`opencode exited with code ${code ?? 'unknown'}`));
  });
}

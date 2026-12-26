import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { errorMessage } from '../adapters/kit/errors.js';
import { log } from '../core/logger.js';
import { experienceUrl } from '../platform/experience.js';
import { exportFileName } from '../transfer/transfer.js';
import { desktopPage } from './page.js';

export type SetupStep = 'install' | 'scan' | 'start';

export interface DesktopDeps {
  version: string;
  bots(): Promise<Array<{ name: string; profile: string; running: boolean }>>;
  agents(): Promise<Array<{ name: string; ok: boolean; homepage: string }>>;
  /** Whether the bots come up before anyone signs in. */
  early(): Promise<boolean>;
  setEarly(on: boolean): Promise<void>;
  /** Whether this program is newer than what the bots run. */
  newer(): Promise<boolean>;
  update(): Promise<void>;
  setup(show: { step(step: SetupStep): void; code(image: string, url: string): void }): Promise<void>;
  control(profile: string, action: 'start' | 'stop' | 'restart'): Promise<void>;
  exported(): Promise<Buffer>;
  imported(data: Buffer, replace: boolean): Promise<void>;
  leave(): Promise<void>;
}

const MAX_IMPORT = 1024 * 1024 * 1024;

export interface Desktop {
  /** Opens the page; what follows `#` lets exactly one browser in. */
  url: string;
  closed: Promise<void>;
  close(): void;
}

function same(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

async function body(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error('文件太大了。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The page of this computer, for its own user only. It ends by itself some time after the page was closed. */
export async function startDesktop(deps: DesktopDeps, { idleMs = 60_000 }: { idleMs?: number } = {}): Promise<Desktop> {
  let invitation = randomBytes(24).toString('hex');
  const session = randomBytes(24).toString('hex');
  const page = desktopPage();
  let seen = Date.now();
  /** The one thing being done; the page shows it and offers nothing else meanwhile. */
  let doing: { what: string; step?: SetupStep; code?: { image: string; url: string } } | undefined;
  let failure: string | undefined;
  // Asking every agent takes seconds and starts programs.
  let agents: ReturnType<DesktopDeps['agents']> | undefined;

  const begin = (what: string, act: () => Promise<void>): void => {
    doing = { what };
    failure = undefined;
    void act().catch((error: unknown) => {
      log.fail('desktop', error, { what });
      failure = errorMessage(error);
    }).finally(() => { doing = undefined; seen = Date.now(); });
  };

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const send = (status: number, type: string, content: string | Buffer, headers: Record<string, string> = {}): void => {
      response.writeHead(status, {
        'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
        ...headers,
      }).end(content);
    };
    const json = (value: object, status = 200): void => send(status, 'application/json', JSON.stringify(value));
    // A name that resolves here must not open the page to a website.
    if (request.headers.host !== `127.0.0.1:${String((server.address() as AddressInfo).port)}`) return send(403, 'text/plain', '');
    const route = `${request.method ?? ''} ${request.url ?? ''}`;
    if (route === 'GET /') return send(200, 'text/html; charset=utf-8', page);
    const token = String(request.headers['x-hailit'] ?? '');
    if (route === 'POST /api/enter') {
      if (!invitation || !same(token, invitation)) return json({}, 403);
      invitation = '';
      return json({ session });
    }
    if (!same(token, session)) return json({}, 403);
    seen = Date.now();
    if (route === 'GET /api/state') {
      agents ??= deps.agents();
      const [bots, early, newer, found] = await Promise.all([deps.bots(), deps.early(), deps.newer(), agents]);
      return json({
        version: deps.version, bots, early, newer, agents: found, doing, failure, platform: process.platform,
        experience: { zh: experienceUrl('zh', deps.version), en: experienceUrl('en', deps.version) },
      });
    }
    if (route === 'GET /api/export') {
      return send(200, 'application/octet-stream', await deps.exported(), { 'content-disposition': `attachment; filename="${exportFileName()}"` });
    }
    if (request.method !== 'POST') return json({}, 404);
    if (doing) return json({}, 409);
    if (route === 'POST /api/import' || route === 'POST /api/import?replace') {
      const data = await body(request, MAX_IMPORT);
      begin('import', () => deps.imported(data, route.endsWith('?replace')));
      return json({});
    }
    const { profile = '', on = false } = JSON.parse((await body(request, 4096)).toString() || '{}') as { profile?: string; on?: boolean };
    switch (request.url) {
      case '/api/agents': agents = undefined; break;
      case '/api/setup':
        begin('setup', () => deps.setup({
          step: (step) => { if (doing) doing = { what: 'setup', step }; },
          code: (image, url) => { if (doing?.step === 'scan') doing.code = { image, url }; },
        }));
        break;
      case '/api/start': case '/api/stop': case '/api/restart': {
        if (!(await deps.bots()).some((bot) => bot.profile === profile)) return json({}, 404);
        const action = request.url.slice('/api/'.length) as 'start' | 'stop' | 'restart';
        begin(action, () => deps.control(profile, action));
        break;
      }
      case '/api/early': begin('early', () => deps.setEarly(on)); break;
      case '/api/update': begin('update', () => deps.update()); break;
      case '/api/leave': begin('leave', () => deps.leave()); break;
      default: return json({}, 404);
    }
    json({});
  };

  const server = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      log.fail('desktop', error, { url: request.url });
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: errorMessage(error) }));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  const timer = setInterval(() => { if (!doing && Date.now() - seen > idleMs) close(); }, Math.min(idleMs, 5_000));
  const close = (): void => { clearInterval(timer); server.close(); server.closeAllConnections(); };
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/#${invitation}`,
    closed: new Promise((resolve) => { server.once('close', resolve); }),
    close,
  };
}

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  /** Optional prerelease tag after `-`, e.g. `rc.1` (`1.2.3-rc.1`). */
  prerelease?: string;
}

export const OFFICIAL_REGISTRY = 'https://registry.npmjs.org';

/** `LARK_BOT_UPGRADE_REGISTRY` pins every lookup and download to one registry. */
export function registryOverride(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.LARK_BOT_UPGRADE_REGISTRY?.trim() || undefined;
}

export function defaultRegistryUrl(): string {
  return registryOverride() ?? OFFICIAL_REGISTRY;
}

/**
 * Parse a semver-ish version (`x.y.z` with an optional `-prerelease`).
 * A leading `v` is tolerated. Returns undefined for unparsable input.
 */
export function parseVersion(value: string): ParsedVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value.trim());
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    ...(match[4] ? { prerelease: match[4] } : {}),
  };
}

/**
 * Compare two version strings. Returns -1 / 0 / 1. Unparsable versions fall
 * back to a lexical comparison so the function never throws.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) {
    return a === b ? 0 : a < b ? -1 : 1;
  }
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  // Prerelease sorts before the release it belongs to: 1.0.0-rc.1 < 1.0.0.
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === undefined) return 1;
  if (pb.prerelease === undefined) return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

/** Per-request timeout for the npm `latest` probe. */
export const NPM_LATEST_TIMEOUT_MS = 15_000;

/** The npm `latest` version, or undefined on any failure: callers treat it as unknown, never as fatal. */
export async function fetchNpmLatestVersionOnce(
  packageName: string,
  registryUrl: string = defaultRegistryUrl(),
  timeoutMs: number = NPM_LATEST_TIMEOUT_MS,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const response = await fetcher(
      `${registryUrl}/${encodeURIComponent(packageName)}/latest`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) return undefined;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === 'string' ? body.version : undefined;
  } catch {
    return undefined;
  }
}

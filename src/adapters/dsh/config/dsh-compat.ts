/** The versions whose interfaces the bridge knows; dsh may change them with the next minor version. */
const OLDEST = [0, 3, 0, 1] as const;

/** Why this version of dsh cannot be used; undefined when it can. */
export function versionProblem(version: string): string | undefined {
  const [, major, minor, patch, tag, build] = /(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.?(\d+)?)?/u.exec(version) ?? [];
  if (Number(major) > 0 || Number(minor) >= 4) return `DeepSeek Harness ${version} is newer than this version of lark-bot knows. Update lark-bot.`;
  // A release counts as newer than all of its release candidates, those as newer than any beta.
  const candidate = tag === undefined ? Infinity : tag === 'rc' ? Number(build) : 0;
  const found = [Number(major), Number(minor), Number(patch), candidate];
  const difference = OLDEST.map((part, index) => found[index]! - part).find((part) => part !== 0) ?? 0;
  return difference >= 0 ? undefined : `DeepSeek Harness ${version} is too old for lark-bot. Update it to 0.3 or newer.`;
}

/**
 * Single source of truth for the DeepSeek Harness compatibility matrix.
 *
 * The bridge pins exact pre-release versions so a release is reproducible.
 * When upstream publishes a stable version, bump every field here, update
 * `package.json` (exact version), run `pnpm ci:local` plus the compatibility
 * probe, then refresh `verifiedAt`. See `docs/COMPATIBILITY.md`.
 */
export interface DshCompatibility {
  /** DeepSeek Harness CLI (`dsh`) version verified against this bot release. */
  harness: string;
  /** `@deepseek-ai/dsh-sdk-client` version the bridge is pinned to. */
  sdkClient: string;
  /** Node.js engine requirement. */
  node: string;
  /** ISO date of the last end-to-end verification. */
  verifiedAt: string;
}

export const DSH_COMPATIBILITY: DshCompatibility = {
  harness: '0.3.0-rc.4',
  sdkClient: '0.3.0-rc.4',
  node: '^24.22.3 || >=26.13.1',
  verifiedAt: '2026-12-22',
};

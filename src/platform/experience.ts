import { ownPackageInfo } from './own-package.js';

const PLATFORMS: Partial<Record<NodeJS.Platform, string>> = { linux: 'linux', darwin: 'macos', win32: 'windows' };

/** The form where people tell how it feels. The bot only shows this link and never calls the address itself. */
export function experienceUrl(lang?: 'zh' | 'en', version = ownPackageInfo().version, platform = process.platform): string {
  const url = new URL('https://id.causally.xyz/experience?product=hailit');
  if (PLATFORMS[platform]) url.searchParams.set('platform', PLATFORMS[platform]);
  if (/^[0-9A-Za-z.+-]{1,32}$/u.test(version)) url.searchParams.set('app', version);
  // Without it the page follows the browser.
  if (lang) url.searchParams.set('lang', lang);
  return url.href;
}

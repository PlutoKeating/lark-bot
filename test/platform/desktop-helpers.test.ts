import { describe, expect, it } from 'vitest';
import { experienceUrl } from '../../src/platform/experience.js';
import { withLoginPath } from '../../src/platform/login-path.js';

describe('experienceUrl', () => {
  it('carries the product, the system, the version and the language, and nothing else', () => {
    expect(experienceUrl('zh', '0.4.0-rc.1', 'darwin')).toBe('https://id.causally.xyz/experience?product=hailit&platform=macos&app=0.4.0-rc.1&lang=zh');
    expect(experienceUrl('en', 'a b', 'freebsd')).toBe('https://id.causally.xyz/experience?product=hailit&lang=en');
  });
});

describe('withLoginPath', () => {
  it('adds what the shell of the user knows, whatever the shell says besides', async () => {
    const run = async () => ({ code: 0, stderr: '', stdout: 'welcome\n__HAILIT_PATH__\nA=1\nPATH=/home/x/.local/bin:/usr/bin\n__HAILIT_PATH__\n' });
    expect((await withLoginPath({ SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' }, 'darwin', run)).PATH).toBe('/home/x/.local/bin:/usr/bin:/bin');
    const env = { SHELL: '/bin/zsh', PATH: '/bin' };
    expect(await withLoginPath(env, 'linux', async () => ({ code: 1, stdout: '', stderr: '' }))).toBe(env);
  });
});

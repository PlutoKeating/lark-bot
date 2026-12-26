import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { desktopPage } from '../src/desktop/page.js';

const picture = readFileSync('assets/brand/hailit-rounded.svg', 'utf8');

it('shows the one picture of the brand everywhere', () => {
  expect(readFileSync('docs/site/docs/public/logo.svg', 'utf8')).toBe(picture);
  expect(desktopPage()).toContain(picture);
});

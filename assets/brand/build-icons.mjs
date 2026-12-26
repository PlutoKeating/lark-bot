// Renders every icon of the repository from the SVG files beside it. The results are committed.
//   PLAYWRIGHT_MODULE=<path to playwright/index.mjs> node assets/brand/build-icons.mjs
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const site = (name) => join(root, 'docs/site/docs/public', name);
const svg = (name, size) => readFileSync(join(here, name), 'utf8')
  .replace(/<svg\b([^>]*)>/u, (_, attributes) => `<svg${attributes.replace(/\s(?:width|height)="[^"]*"/gu, '')} width="${size}" height="${size}">`);
const font = (weight) => readFileSync(join(root, `docs/site/.vitepress/theme/fonts/sora-latin-${weight}-normal.woff2`)).toString('base64');

const browser = await chromium.launch();
const page = await browser.newPage();

async function shot(html, width, height) {
  await page.setViewportSize({ width, height });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${html}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ omitBackground: true });
}
const icon = (name, size) => shot(`<div style="width:${size}px;height:${size}px;line-height:0">${svg(name, size)}</div>`, size, size);

/** An ICO whose images are PNG files. */
function ico(entries) {
  const header = Buffer.alloc(6 + 16 * entries.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach(({ size, png }, index) => {
    const at = 6 + 16 * index;
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...entries.map(({ png }) => png)]);
}
const icons = async (sizes) => {
  const entries = [];
  for (const size of sizes) entries.push({ size, png: await icon('hailit-rounded.svg', size) });
  return ico(entries);
};

writeFileSync(join(root, 'assets/hailit.png'), await icon('hailit-rounded.svg', 1024));
writeFileSync(join(root, 'assets/hailit.ico'), await icons([16, 24, 32, 48, 64, 128, 256]));
copyFileSync(join(here, 'hailit-rounded.svg'), site('logo.svg'));
writeFileSync(site('favicon.ico'), await icons([16, 32, 48]));
writeFileSync(site('apple-touch-icon.png'), await icon('hailit-square.svg', 180));
writeFileSync(site('og.png'), await shot(`<style>
@font-face{font-family:Sora;font-weight:500;src:url(data:font/woff2;base64,${font(500)})}
main{box-sizing:border-box;width:1200px;height:630px;padding:0 96px;background:#0b1512;color:#eef3ef;display:flex;align-items:center;gap:80px;font-family:Sora,"Noto Sans SC"}
h1{margin:0 0 28px;font-size:104px;line-height:1;font-weight:500;letter-spacing:-.03em}p{margin:0;font-size:42px;line-height:1.5}
</style><main>${svg('hailit-rounded.svg', 340)}<div><h1>Hail<span style="color:#7fe0be">It</span></h1><p>当 agent 开始工作，<br>人开始生活</p></div></main>`, 1200, 630));
await browser.close();

import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // As in tsup.config.ts: importing a picture gives its text.
  plugins: [{ name: 'svg-text', enforce: 'pre', load: (id) => id.endsWith('.svg') ? `export default ${JSON.stringify(readFileSync(id, 'utf8'))}` : undefined }],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    coverage: {
      reporter: ['text', 'json-summary'],
    },
  },
});

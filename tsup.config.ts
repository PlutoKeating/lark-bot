import { defineConfig, type Options } from 'tsup';

const shared: Options = {
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  splitting: false,
  sourcemap: true,
  clean: false,
  loader: { '.svg': 'text' },
};

export default defineConfig([
  {
    ...shared,
    entry: { cli: 'src/cli.ts' },
    // The SDK client is small, but its package depends on the whole of dsh; nobody has to install that for another agent.
    noExternal: [/^@deepseek-ai\//u],
  },
  {
    ...shared,
    // Runs inside dsh, which resolves its own packages (the peer dependencies) to the copies it ships.
    entry: { 'dsh-sdk-server': 'src/adapters/dsh/sdk-server.ts' },
  },
]);

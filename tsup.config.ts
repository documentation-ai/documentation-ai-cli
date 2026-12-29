import { chmodSync } from 'node:fs';
import { defineConfig } from 'tsup';

import packageJson from './package.json' with { type: 'json' };

export default defineConfig({
  entry: { cli: 'src/cli.ts' },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  minify: true,
  clean: true,
  sourcemap: false,
  dts: false,
  splitting: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
  define: {
    __CLI_VERSION__: JSON.stringify(packageJson.version),
  },
  external: ['@vvago/vale'],
  onSuccess: async () => {
    chmodSync('dist/cli.js', 0o755);
  },
});

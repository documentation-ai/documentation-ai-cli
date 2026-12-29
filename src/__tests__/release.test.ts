import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error release script is plain ESM without a .d.mts file
import { exposedInternals, stageNpmPackage } from '../../scripts/release.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeRepo(cliJsContent: string): string {
  const root = `${makeTempDir('dai-rel-')}/`;
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'dai',
      version: '0.1.0',
      description: 'CLI',
      license: 'MIT',
      type: 'module',
      bin: { dai: './dist/cli.js' },
      engines: { node: '>=20.0.0' },
      files: ['dist', '!dist/**/*.map', 'preview'],
      scripts: { build: 'tsup', release: 'node scripts/release.mjs' },
      dependencies: { chokidar: '^4.0.3' },
      optionalDependencies: { '@vvago/vale': '3.25.1' },
      devDependencies: { vitest: '^4.0.0' },
    }),
  );
  writeFileSync(path.join(root, 'README.md'), '# dai\n');
  writeFileSync(path.join(root, 'LICENSE'), 'MIT\n');
  writeFileSync(path.join(root, 'dist', 'cli.js'), cliJsContent);
  writeFileSync(path.join(root, 'dist', 'cli.js.map'), '{"mappings":""}');
  mkdirSync(path.join(root, 'preview'));
  writeFileSync(path.join(root, 'preview', 'preview.tar.gz'), 'archive');
  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('release script helpers', () => {
  it('stages trimmed package.json without devDependencies/scripts or .map files', () => {
    const root = createFakeRepo(
      '#!/usr/bin/env node\nconst u = "http://127.0.0.1:3000"; const h = "http://localhost:3000"; const e = process.env.DAI_HOME;\n',
    );
    const stageDir = path.join(root, '.npm-package');

    stageNpmPackage(root, stageDir);

    const stagedPkg = JSON.parse(readFileSync(path.join(stageDir, 'package.json'), 'utf8'));
    expect(stagedPkg.bin).toEqual({ dai: './dist/cli.js' });
    expect(stagedPkg.engines).toEqual({ node: '>=20.0.0' });
    expect(stagedPkg.dependencies).toEqual({ chokidar: '^4.0.3' });
    expect(stagedPkg.optionalDependencies).toEqual({ '@vvago/vale': '3.25.1' });
    expect(stagedPkg.scripts).toBeUndefined();
    expect(stagedPkg.devDependencies).toBeUndefined();
    expect(readFileSync(path.join(stageDir, 'preview/preview.tar.gz'), 'utf8')).toBe('archive');

    // Legitimate loopback URLs and process.env do not trigger false positives.
    expect(exposedInternals(stageDir)).toEqual([]);
  });

  it('detects source maps, keys, local paths, and internal credentials', () => {
    const cases: Array<[string, RegExp]> = [
      ['#!/usr/bin/env node\n//# sourceMappingURL=cli.js.map\n', /source map/],
      ['#!/usr/bin/env node\nconst k = "sk_abcdefghijklmnopqrstuvwxyz1234";\n', /key/],
      ['#!/usr/bin/env node\nconst p = "/Users/alice/work/repo";\n', /local path/],
      ['#!/usr/bin/env node\nconst u = "https://abc.r2.cloudflarestorage.com/b";\n', /internal service/],
      ['#!/usr/bin/env node\nconst e = process.env.R2_SECRET_ACCESS_KEY;\n', /internal service/],
      ['#!/usr/bin/env node\nconst e = "https://xyz.upstash.io";\n', /internal service/],
    ];

    for (const [content, expected] of cases) {
      const root = createFakeRepo(content);
      const stageDir = path.join(root, '.npm-package');
      stageNpmPackage(root, stageDir);
      const leaks: string[] = exposedInternals(stageDir);
      expect(leaks.some((msg: string) => expected.test(msg))).toBe(true);
    }
  });
});

// Releases the CLI to npm, by hand: `npm run release` (or `npm run release -- --dry-run`).
//
// 1. Checks: this repository and the App's are committed, and this version is not on npm yet.
// 2. Typechecks, builds, packs the preview app from the App repository, and runs the tests on the result.
// 3. Stages `.npm-package/` with built dist/, preview/, README.md, LICENSE, and trimmed package.json.
// 4. Scans packed files for source maps, keys, local paths, and internal credentials.
// 5. Publishes from `.npm-package/` (unless --dry-run).
import { execSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';

import { APP_DIR, PREVIEW_ARCHIVE, buildPreview } from './build-preview.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NPM_PACKAGE_DIR = `${ROOT}.npm-package`;
/** `private` is left out: it only stops a plain `npm publish`, which would skip the checks below. */
const PUBLISHED_FIELDS = [
  'name',
  'version',
  'description',
  'keywords',
  'license',
  'homepage',
  'repository',
  'bugs',
  'type',
  'bin',
  'engines',
  'files',
  'publishConfig',
  'dependencies',
  'optionalDependencies',
];

// Legitimate loopback hosts (127.0.0.1 / localhost) and CLI process.env overrides are allowed.
export const FORBIDDEN_IN_RELEASE = [
  ['a source map', /sourceMappingURL|sourcesContent/],
  [
    'a key',
    /\b(?:sk|pk|rt|tpuf)_[A-Za-z0-9]{20,}|\btr_(?:dev|prod|stg)_|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  ],
  ['a local path', /\/Users\/|\/home\/[a-z]/],
  [
    'an internal service or credential',
    /r2\.cloudflarestorage\.com|upstash\.io|supabase\.co|\b(?:R2|CLI_R2|UPSTASH|TURBOPUFFER|SUPABASE)_[A-Z0-9_]*(?:KEY|TOKEN|SECRET|ENDPOINT|URL)\b/,
  ],
];

const isDryRun = process.argv.includes('--dry-run');
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

const output = (command, cwd = ROOT) =>
  execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function stop(message) {
  console.error(`\nRelease stopped: ${message}`);
  process.exit(1);
}

function run(command, options = {}) {
  try {
    execSync(command, { cwd: ROOT, stdio: 'inherit', ...options });
  } catch {
    stop(`"${command}" failed (see above).`);
  }
}

const step = (message) => console.log(`\n▸ ${message}`);

function isPublishedOnNpm(name, version) {
  try {
    return output(`npm view ${name}@${version} version`) === version;
  } catch {
    return false;
  }
}

export function stageNpmPackage(rootDir = ROOT, targetDir = NPM_PACKAGE_DIR) {
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  const manifest = JSON.parse(readFileSync(`${rootDir}package.json`, 'utf8'));
  const publishedManifest = Object.fromEntries(
    PUBLISHED_FIELDS.filter((field) => field in manifest).map((field) => [field, manifest[field]]),
  );
  writeFileSync(`${targetDir}/package.json`, `${JSON.stringify(publishedManifest, null, 2)}\n`);

  for (const file of ['README.md', 'LICENSE']) {
    copyFileSync(`${rootDir}${file}`, `${targetDir}/${file}`);
  }

  cpSync(`${rootDir}dist`, `${targetDir}/dist`, {
    recursive: true,
    filter: (source) => !source.endsWith('.map'),
  });
  cpSync(`${rootDir}preview`, `${targetDir}/preview`, { recursive: true });
}

export function exposedInternals(targetDir = NPM_PACKAGE_DIR) {
  const [pack] = JSON.parse(output('npm pack --dry-run --json', targetDir));
  const shipped = pack.files
    .map((file) => file.path)
    // The App's build script checks the preview app's files before it packs them.
    .filter((filePath) => !['README.md', 'LICENSE', PREVIEW_ARCHIVE].includes(filePath));

  return shipped.flatMap((filePath) => {
    if (filePath.endsWith('.map')) {
      return [`${filePath}: a source map`];
    }
    const text = readFileSync(`${targetDir}/${filePath}`, 'utf8');
    return FORBIDDEN_IN_RELEASE.filter(([, pattern]) => pattern.test(text)).map(
      ([what]) => `${filePath}: ${what}`,
    );
  });
}

if (isMain) {
  const { name, version } = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8'));

  step(`${name}@${version}${isDryRun ? ' (dry run)' : ''}`);
  if (output('git status --porcelain')) {
    stop('commit your changes first, so the release matches the repository.');
  }
  if (output('git status --porcelain', APP_DIR)) {
    stop(`commit the changes in ${APP_DIR} first, because its preview app ships in this package.`);
  }
  if (isPublishedOnNpm(name, version)) {
    stop(`${version} is already on npm. Bump the version in package.json.`);
  }

  if (!isDryRun) {
    try {
      console.log(`  npm user: ${output('npm whoami')}`);
    } catch {
      stop('log in to npm first: npm login');
    }
  }

  step('Types and build');
  run('npm run typecheck');
  run('npm run build');

  const cliPath = `${ROOT}dist/cli.js`;
  if (!existsSync(cliPath)) {
    stop('dist/cli.js was not produced by build.');
  }
  const cliHead = readFileSync(cliPath, 'utf8').slice(0, 64);
  if (!cliHead.startsWith('#!/usr/bin/env node')) {
    stop('dist/cli.js is missing the #!/usr/bin/env node shebang.');
  }
  const mode = statSync(cliPath).mode;
  if ((mode & 0o111) === 0) {
    stop('dist/cli.js is not executable.');
  }

  step('Preview app');
  try {
    buildPreview();
  } catch {
    stop('the preview app was not built (see above).');
  }

  // After the builds, because the tests run the built command and the preview app's API page generators.
  step('Tests');
  run('npm test');

  step('Staging .npm-package/ and checking what ships');
  stageNpmPackage();
  const leaks = exposedInternals();
  if (leaks.length) {
    stop(`these would be published:\n  ${leaks.join('\n  ')}`);
  }
  console.log('  ok   .npm-package/ passed leak scan');

  if (isDryRun) {
    console.log(`\nDry run passed. Ready to publish ${name}@${version} from .npm-package/.`);
    process.exit(0);
  }

  step(`Publishing ${name}@${version} to npm`);
  run('npm publish', { cwd: NPM_PACKAGE_DIR });
  console.log(`\nReleased ${name}@${version} to npm.`);
}

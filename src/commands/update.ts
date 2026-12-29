import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { CLI_NAME, PACKAGE_NAME, getCliVersion } from '../config/brand.js';
import { getErrorMessage } from '../utils/errors.js';
import { fetchLatestNpmVersion, isNewerVersion } from '../utils/notifier.js';
import { bold, formatPath, printError, tone, withProgress } from '../utils/terminal.js';

const execFileAsync = promisify(execFile);
const LATEST_PACKAGE = `${PACKAGE_NAME}@latest`;
/** Where pnpm, yarn and bun keep global installs. Unlike npm, they have a package.json there. */
const GLOBAL_INSTALL_RE = /\/(?:pnpm|yarn)\/(?:data\/)?global\/|\/\.bun\/install\/global\//;

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

const GLOBAL_INSTALL_ARGS: Record<PackageManager, string[]> = {
  npm: ['install', '-g', LATEST_PACKAGE],
  pnpm: ['add', '-g', LATEST_PACKAGE],
  yarn: ['global', 'add', LATEST_PACKAGE],
  bun: ['add', '-g', LATEST_PACKAGE],
};

/** The CLI's real file: a global install runs it through a symlink in the bin folder, which names no package manager. */
function getRunningScriptPath(): string {
  return process.argv[1] ? realpathSync(process.argv[1]) : '';
}

export function detectPackageManager(scriptPath: string): PackageManager | null {
  const normalized = scriptPath.replace(/\\/g, '/').toLowerCase();
  if (normalized.includes('/pnpm/') || normalized.includes('/.pnpm/')) return 'pnpm';
  if (normalized.includes('/yarn/') || normalized.includes('/.yarn/')) return 'yarn';
  if (normalized.includes('/.bun/') || normalized.includes('/bun/')) return 'bun';
  if (normalized.includes('/node_modules/')) return 'npm';
  return null;
}

/** The project whose dependency this CLI is, or null when it is installed globally. */
export function findOwningProject(scriptPath: string): string | null {
  if (GLOBAL_INSTALL_RE.test(scriptPath.replace(/\\/g, '/'))) return null;
  const [installDir, ...rest] = scriptPath.split(`${path.sep}node_modules${path.sep}`);
  return rest.length > 0 && existsSync(path.join(installDir, 'package.json')) ? installDir : null;
}

export interface UpdateCommandOptions {
  fetchImpl?: typeof fetch;
  scriptPath?: string;
  currentVersion?: string;
  runInstall?: (command: string, args: string[]) => Promise<unknown>;
}

// npm, pnpm and yarn are .cmd files on Windows, which only a shell can start.
const runInstallCommand = (command: string, args: string[]) =>
  execFileAsync(command, args, { shell: process.platform === 'win32' });

export async function runUpdateCommand(options: UpdateCommandOptions = {}): Promise<number> {
  const { fetchImpl, scriptPath = getRunningScriptPath(), runInstall = runInstallCommand } = options;
  const currentVersion = options.currentVersion ?? getCliVersion();

  let latestVersion: string;
  try {
    latestVersion = await withProgress('Checking for a newer version', () => fetchLatestNpmVersion(fetchImpl));
  } catch (error) {
    printError(`Could not check for a newer version: ${getErrorMessage(error)}`);
    return 1;
  }
  if (!isNewerVersion(latestVersion, currentVersion)) {
    console.log(`${tone('✔', 'success')} You're on the latest version, ${bold(`v${currentVersion}`)}.`);
    return 0;
  }

  const packageManager = detectPackageManager(scriptPath);
  const owningProject = findOwningProject(scriptPath);
  if (!packageManager || owningProject) {
    const command = owningProject
      ? `${packageManager === 'npm' ? 'npm install' : `${packageManager} add`} ${LATEST_PACKAGE}`
      : `npm install -g ${LATEST_PACKAGE}`;
    const place = owningProject ? ` in ${formatPath(owningProject)}, which has ${CLI_NAME} as a dependency` : '';
    console.log(`${tone('▲', 'warning')} v${latestVersion} is out; this is v${currentVersion}. To update, run this${place}:`);
    console.log(`  ${bold(command)}`);
    return 0;
  }

  const args = GLOBAL_INSTALL_ARGS[packageManager];
  try {
    await withProgress(`Updating to v${latestVersion}`, () => runInstall(packageManager, args));
  } catch (error) {
    printError(`The update failed: ${getErrorMessage(error)}`, `Run it yourself: ${packageManager} ${args.join(' ')}`);
    return 1;
  }
  console.log(`${tone('✔', 'success')} Updated from v${currentVersion} to ${bold(`v${latestVersion}`)}.`);
  return 0;
}

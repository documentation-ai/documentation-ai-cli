import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  ensureClient,
  fetchManifest,
  getInstalledClientVersion,
  type ClientManifest,
} from '../client/client-manager.js';
import { CLI_NAME, PACKAGE_NAME, getCliVersion } from '../config/brand.js';
import { fetchLatestNpmVersion, isNewerVersion } from '../utils/notifier.js';

const execFileAsync = promisify(execFile);

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export function detectPackageManager(scriptPath: string | undefined = process.argv[1]): PackageManager | null {
  if (!scriptPath) return null;
  const normalized = scriptPath.replace(/\\/g, '/').toLowerCase();
  if (normalized.includes('/pnpm/') || normalized.includes('/.pnpm/')) return 'pnpm';
  if (normalized.includes('/yarn/') || normalized.includes('/.yarn/')) return 'yarn';
  if (normalized.includes('/.bun/') || normalized.includes('/bun/')) return 'bun';
  if (normalized.includes('/node_modules/')) return 'npm';
  return null;
}

export function getGlobalInstallCommand(
  pm: PackageManager,
  packageName: string = PACKAGE_NAME,
): { command: string; args: string[]; display: string } {
  switch (pm) {
    case 'pnpm':
      return {
        command: 'pnpm',
        args: ['add', '-g', `${packageName}@latest`],
        display: `pnpm add -g ${packageName}@latest`,
      };
    case 'yarn':
      return {
        command: 'yarn',
        args: ['global', 'add', `${packageName}@latest`],
        display: `yarn global add ${packageName}@latest`,
      };
    case 'bun':
      return {
        command: 'bun',
        args: ['add', '-g', `${packageName}@latest`],
        display: `bun add -g ${packageName}@latest`,
      };
    case 'npm':
    default:
      return {
        command: 'npm',
        args: ['install', '-g', `${packageName}@latest`],
        display: `npm install -g ${packageName}@latest`,
      };
  }
}

export interface UpdateCommandOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  scriptPath?: string;
  currentVersion?: string;
  runInstall?: (command: string, args: string[]) => Promise<void>;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

export async function runUpdateCommand(options: UpdateCommandOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const currentCliVersion = options.currentVersion ?? getCliVersion();
  const installedClientVersion = getInstalledClientVersion(env);
  const log = options.log ?? ((msg: string) => console.log(msg));
  const error = options.error ?? ((msg: string) => console.error(msg));
  const runInstall =
    options.runInstall ??
    (async (command: string, args: string[]) => {
      await execFileAsync(command, args);
    });

  const [npmResult, clientResult] = await Promise.allSettled([
    fetchLatestNpmVersion({ packageName: PACKAGE_NAME, fetchImpl }),
    fetchManifest({ env, fetchImpl }),
  ]);

  let hasError = false;

  // 1. Update cached preview client from CDN.
  if (clientResult.status === 'fulfilled') {
    const manifest: ClientManifest = clientResult.value;
    if (installedClientVersion === manifest.version) {
      log(`Preview client is already up to date (v${installedClientVersion}).`);
    } else {
      try {
        const resolved = await ensureClient({
          env,
          fetchImpl,
          manifest,
          logger: { info: log, warn: error },
        });
        log(
          `Updated preview client: ${installedClientVersion ?? 'none'} -> v${resolved.version}.`,
        );
      } catch (err) {
        hasError = true;
        error(`Failed to update preview client: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } else {
    hasError = true;
    error(
      `Failed to check preview client updates: ${
        clientResult.reason instanceof Error ? clientResult.reason.message : String(clientResult.reason)
      }`,
    );
  }

  // 2. Check / update global CLI package from npm.
  if (npmResult.status === 'fulfilled') {
    const latestCliVersion = npmResult.value;
    if (!isNewerVersion(latestCliVersion, currentCliVersion)) {
      log(`${CLI_NAME} CLI is already up to date (v${currentCliVersion}).`);
    } else {
      const pm = detectPackageManager(options.scriptPath);
      if (!pm) {
        log(
          `New ${CLI_NAME} CLI version available: v${currentCliVersion} -> v${latestCliVersion}. Update manually with: npm install -g ${PACKAGE_NAME}@latest`,
        );
      } else {
        const install = getGlobalInstallCommand(pm, PACKAGE_NAME);
        log(`Updating ${CLI_NAME} CLI (v${currentCliVersion} -> v${latestCliVersion}) via \`${install.display}\`...`);
        try {
          await runInstall(install.command, install.args);
          log(`Updated ${CLI_NAME} CLI to v${latestCliVersion}.`);
        } catch (err) {
          hasError = true;
          error(
            `Failed to update ${CLI_NAME} CLI: ${err instanceof Error ? err.message : String(err)}. Try running \`${install.display}\` manually.`,
          );
        }
      }
    }
  } else {
    hasError = true;
    error(
      `Failed to check npm registry for ${PACKAGE_NAME}: ${
        npmResult.reason instanceof Error ? npmResult.reason.message : String(npmResult.reason)
      }`,
    );
  }

  return hasError ? 1 : 0;
}

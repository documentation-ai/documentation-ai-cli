import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI_NAME = 'dai';
export const PACKAGE_NAME = '@documentation-ai/cli';
export const HOME_DIR_NAME = '.dai';

export const ENV_KEYS = {
  home: 'DAI_HOME',
  localClientPath: 'DAI_LOCAL_CLIENT_PATH',
  disableAutoUpdate: 'DAI_DISABLE_AUTOUPDATE',
} as const;

declare const __CLI_VERSION__: string | undefined;

let cachedPackageVersion: string | null = null;

export function getCliVersion(): string {
  if (typeof __CLI_VERSION__ === 'string' && __CLI_VERSION__.length > 0) {
    return __CLI_VERSION__;
  }
  if (cachedPackageVersion) {
    return cachedPackageVersion;
  }
  try {
    const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    cachedPackageVersion = pkg.version ?? '0.0.0';
    return cachedPackageVersion;
  } catch {
    return '0.0.0';
  }
}

export function getDaiHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[ENV_KEYS.home]?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), HOME_DIR_NAME);
}

/** Holds the preview app, unpacked once for each version of this package. */
export function getClientRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getDaiHome(env), 'client');
}

/** The last copy of each API spec that documentation.json links to by web address, for working offline. */
export function getSpecCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getDaiHome(env), 'specs');
}

export function getLocalClientPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env[ENV_KEYS.localClientPath]?.trim();
  return override || undefined;
}

export function isAutoUpdateDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env[ENV_KEYS.disableAutoUpdate] === '1' ||
    env.DO_NOT_TRACK === '1' ||
    Boolean(env.CI)
  );
}

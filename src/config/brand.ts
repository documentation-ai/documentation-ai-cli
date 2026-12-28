import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI_NAME = 'dai';
export const PACKAGE_NAME = 'dai';
export const HOME_DIR_NAME = '.dai';
export const CONFIG_DIR_NAME = 'dai';
export const DEFAULT_CDN_URL = 'https://cli-cdn.documentation.ai';
export const CONTRACT_VERSION = 1;
export const MANIFEST_PATH = 'v1/latest.json';

export const ENV_KEYS = {
  cdnUrl: 'DAI_CDN_URL',
  home: 'DAI_HOME',
  configDir: 'DAI_CONFIG_DIR',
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

export function getCdnUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env[ENV_KEYS.cdnUrl]?.trim() || DEFAULT_CDN_URL;
  return raw.replace(/\/+$/, '');
}

export function getManifestUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${getCdnUrl(env)}/${MANIFEST_PATH}`;
}

export function getDaiHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[ENV_KEYS.home]?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), HOME_DIR_NAME);
}

export function getClientRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getDaiHome(env), 'client');
}

export function getCurrentClientDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getClientRoot(env), 'current');
}

export function getConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[ENV_KEYS.configDir]?.trim();
  if (override) {
    return path.resolve(override);
  }
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const base = xdgConfigHome ? path.resolve(xdgConfigHome) : path.join(os.homedir(), '.config');
  return path.join(base, CONFIG_DIR_NAME);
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

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  CLI_NAME,
  PACKAGE_NAME,
  getCliVersion,
  getConfigDir,
  isAutoUpdateDisabled,
} from '../config/brand.js';

export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_REGISTRY_TIMEOUT_MS = 1500;

export interface CliConfig {
  lastUpdateCheck?: number;
  latestVersion?: string;
}

export interface CheckUpdateOptions {
  env?: NodeJS.ProcessEnv;
  now?: number;
  currentVersion?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onNotice?: (message: string) => void;
}

function parseSemver(version: string): [number, number, number] | null {
  const cleaned = version.trim().replace(/^v/, '').split('-')[0] ?? '';
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

export function readCliConfig(configDir: string): CliConfig {
  const filePath = path.join(configDir, 'config.json');
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as CliConfig;
  } catch {
    return {};
  }
}

export function writeCliConfig(configDir: string, config: CliConfig): void {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

export async function fetchLatestNpmVersion(options: {
  packageName?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): Promise<string> {
  const pkg = options.packageName ?? PACKAGE_NAME;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 2500;
  const url = `https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) {
      throw new Error(`npm registry request failed with HTTP ${response.status}.`);
    }
    const data = (await response.json()) as { version?: unknown };
    if (typeof data.version !== 'string' || !data.version.trim()) {
      throw new Error('npm registry response is missing a version field.');
    }
    return data.version.trim();
  } finally {
    clearTimeout(timer);
  }
}

export async function checkForUpdateNotice(options: CheckUpdateOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env;
  if (isAutoUpdateDisabled(env)) {
    return null;
  }

  const now = options.now ?? Date.now();
  const currentVersion = options.currentVersion ?? getCliVersion();
  const configDir = getConfigDir(env);
  const cached = readCliConfig(configDir);

  let latestVersion = cached.latestVersion;
  const isFresh =
    typeof cached.lastUpdateCheck === 'number' &&
    now - cached.lastUpdateCheck >= 0 &&
    now - cached.lastUpdateCheck < UPDATE_CHECK_INTERVAL_MS;

  if (!isFresh) {
    try {
      latestVersion = await fetchLatestNpmVersion({
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs ?? DEFAULT_REGISTRY_TIMEOUT_MS,
      });
      writeCliConfig(configDir, {
        ...cached,
        lastUpdateCheck: now,
        latestVersion,
      });
    } catch {
      // Never fail or block CLI execution on background update checks.
      return null;
    }
  }

  if (latestVersion && isNewerVersion(latestVersion, currentVersion)) {
    const notice = `Update available: ${currentVersion} -> ${latestVersion}. Run \`${CLI_NAME} update\` to upgrade.`;
    if (options.onNotice) {
      options.onNotice(notice);
    } else {
      console.error(`\n${notice}\n`);
    }
    return notice;
  }

  return null;
}

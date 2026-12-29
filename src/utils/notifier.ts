import { PACKAGE_NAME, getCliVersion, isUpdateCheckDisabled } from '../config/brand.js';

const REGISTRY_TIMEOUT_MS = 2500;

export interface CheckUpdateOptions {
  env?: NodeJS.ProcessEnv;
  currentVersion?: string;
  fetchImpl?: typeof fetch;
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

export async function fetchLatestNpmVersion(fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(PACKAGE_NAME)}/latest`, {
    signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
    headers: { 'Cache-Control': 'no-cache' },
  });
  if (!response.ok) throw new Error(`the npm registry answered HTTP ${response.status}`);

  const { version } = (await response.json()) as { version?: unknown };
  if (typeof version !== 'string') throw new Error('the npm registry sent no version');
  return version;
}

/** The newer version on npm, or null when this one is current or npm can't be reached. */
export async function findNewerVersion(options: CheckUpdateOptions = {}): Promise<string | null> {
  if (isUpdateCheckDisabled(options.env)) return null;
  try {
    const latestVersion = await fetchLatestNpmVersion(options.fetchImpl);
    return isNewerVersion(latestVersion, options.currentVersion ?? getCliVersion()) ? latestVersion : null;
  } catch {
    // Offline, which the preview doesn't need the internet for.
    return null;
  }
}

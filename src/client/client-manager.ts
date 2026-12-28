import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

import {
  CONTRACT_VERSION,
  MANIFEST_PATH,
  getCdnUrl,
  getClientRoot,
  getCurrentClientDir,
  getLocalClientPath,
} from '../config/brand.js';

const execFileAsync = promisify(execFile);

const DEFAULT_MANIFEST_TIMEOUT_MS = 2500;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export interface ClientManifest {
  contractVersion: number;
  version: string;
  tarballUrl: string;
  sha256: string;
  sizeBytes: number;
  releasedAt?: string;
}

export interface ResolvedClient {
  serverDir: string;
  version: string;
  updated: boolean;
  offline?: boolean;
}

export interface FetchManifestOptions {
  cdnUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export interface EnsureClientOptions {
  localClientPath?: string;
  cdnUrl?: string;
  manifestTimeoutMs?: number;
  downloadTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  force?: boolean;
  manifest?: ClientManifest;
  logger?: {
    info?: (message: string) => void;
    warn?: (message: string) => void;
  };
}

function readVersionFile(dir: string): string | null {
  const versionFile = path.join(dir, 'client-version.txt');
  if (!existsSync(versionFile)) return null;
  try {
    const value = readFileSync(versionFile, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

export function getInstalledClientVersion(env: NodeJS.ProcessEnv = process.env): string | null {
  const currentDir = getCurrentClientDir(env);
  if (!existsSync(path.join(currentDir, 'server.js'))) {
    return null;
  }
  return readVersionFile(currentDir);
}

export function validateManifest(raw: unknown): ClientManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid client manifest: expected a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.contractVersion !== CONTRACT_VERSION) {
    throw new Error(
      `Incompatible client manifest contract version: expected ${CONTRACT_VERSION}, got ${String(obj.contractVersion)}.`,
    );
  }
  if (typeof obj.version !== 'string' || !obj.version.trim()) {
    throw new Error('Invalid client manifest: missing version.');
  }
  if (typeof obj.tarballUrl !== 'string' || !obj.tarballUrl.trim()) {
    throw new Error('Invalid client manifest: missing tarballUrl.');
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(obj.tarballUrl);
  } catch {
    throw new Error(`Invalid client manifest: malformed tarballUrl "${obj.tarballUrl}".`);
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error(`Invalid client manifest: unsupported tarballUrl protocol "${parsedUrl.protocol}".`);
  }
  if (typeof obj.sha256 !== 'string' || !SHA256_HEX_RE.test(obj.sha256)) {
    throw new Error('Invalid client manifest: sha256 must be a 64-character hex string.');
  }
  if (typeof obj.sizeBytes !== 'number' || !Number.isFinite(obj.sizeBytes) || obj.sizeBytes < 0) {
    throw new Error('Invalid client manifest: sizeBytes must be a non-negative number.');
  }
  const manifest: ClientManifest = {
    contractVersion: obj.contractVersion,
    version: obj.version.trim(),
    tarballUrl: obj.tarballUrl.trim(),
    sha256: obj.sha256.toLowerCase(),
    sizeBytes: obj.sizeBytes,
  };
  if (typeof obj.releasedAt === 'string') {
    manifest.releasedAt = obj.releasedAt;
  }
  return manifest;
}

export async function fetchManifest(options: FetchManifestOptions = {}): Promise<ClientManifest> {
  const env = options.env ?? process.env;
  const cdnUrl = (options.cdnUrl ?? getCdnUrl(env)).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_MANIFEST_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${cdnUrl}/${MANIFEST_PATH}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) {
      throw new Error(`Manifest request failed with HTTP ${response.status} (${url}).`);
    }
    const data = await response.json();
    return validateManifest(data);
  } finally {
    clearTimeout(timer);
  }
}

async function downloadAndHash(
  url: string,
  destPath: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ sha256: string; sizeBytes: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const hash = createHash('sha256');
  let sizeBytes = 0;

  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) {
      throw new Error(`Client download failed with HTTP ${response.status} (${url}).`);
    }
    if (!response.body) {
      throw new Error(`Client download returned an empty body (${url}).`);
    }

    const fileStream = createWriteStream(destPath);
    const nodeReadable = Readable.fromWeb(
      response.body as import('node:stream/web').ReadableStream<Uint8Array>,
    );

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        fileStream.destroy();
        reject(err);
      };

      nodeReadable.on('data', (chunk: Buffer | Uint8Array) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buf);
        sizeBytes += buf.byteLength;
      });
      nodeReadable.on('error', fail);
      fileStream.on('error', fail);
      fileStream.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });

      nodeReadable.pipe(fileStream);
    });

    return { sha256: hash.digest('hex'), sizeBytes };
  } finally {
    clearTimeout(timer);
  }
}

async function extractTarball(tarballPath: string, destDir: string): Promise<void> {
  try {
    await execFileAsync('tar', ['-xzf', tarballPath, '-C', destDir]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to extract client archive: ${detail}`);
  }
}

export async function ensureClient(options: EnsureClientOptions = {}): Promise<ResolvedClient> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const info = options.logger?.info ?? (() => {});
  const warn = options.logger?.warn ?? ((msg: string) => console.warn(msg));

  const localOverride = options.localClientPath ?? getLocalClientPath(env);
  if (localOverride) {
    const serverDir = path.resolve(localOverride);
    const serverEntry = path.join(serverDir, 'server.js');
    if (!existsSync(serverEntry)) {
      throw new Error(`Local client server not found at ${serverEntry}.`);
    }
    return {
      serverDir,
      version: 'local',
      updated: false,
    };
  }

  const clientRoot = getClientRoot(env);
  const currentDir = path.join(clientRoot, 'current');
  const lastDir = path.join(clientRoot, 'current-last');
  const hasCached = existsSync(path.join(currentDir, 'server.js'));
  const cachedVersion = hasCached ? readVersionFile(currentDir) : null;

  let manifest: ClientManifest;
  if (options.manifest) {
    manifest = validateManifest(options.manifest);
  } else {
    try {
      manifest = await fetchManifest({
        cdnUrl: options.cdnUrl,
        timeoutMs: options.manifestTimeoutMs,
        fetchImpl,
        env,
      });
    } catch (err) {
      if (hasCached) {
        const reason = err instanceof Error ? err.message : String(err);
        warn(`Warning: unable to check for preview client updates (${reason}). Using cached version ${cachedVersion ?? 'unknown'}.`);
        return {
          serverDir: currentDir,
          version: cachedVersion ?? 'unknown',
          updated: false,
          offline: true,
        };
      }
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Unable to fetch preview client manifest and no cached client is installed: ${reason}`,
      );
    }
  }

  if (!options.force && hasCached && cachedVersion === manifest.version) {
    return {
      serverDir: currentDir,
      version: cachedVersion,
      updated: false,
    };
  }

  mkdirSync(clientRoot, { recursive: true });
  const tempTarball = path.join(clientRoot, `.download-${process.pid}-${Date.now()}.tar.gz`);
  let movedToLast = false;

  info(`Downloading preview client v${manifest.version}...`);

  try {
    rmSync(lastDir, { recursive: true, force: true });
    if (existsSync(currentDir)) {
      renameSync(currentDir, lastDir);
      movedToLast = true;
    }

    const { sha256 } = await downloadAndHash(
      manifest.tarballUrl,
      tempTarball,
      options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
      fetchImpl,
    );

    if (sha256.toLowerCase() !== manifest.sha256.toLowerCase()) {
      throw new Error(
        `Client archive SHA-256 mismatch: expected ${manifest.sha256.toLowerCase()}, got ${sha256.toLowerCase()}.`,
      );
    }

    mkdirSync(currentDir, { recursive: true });
    await extractTarball(tempTarball, currentDir);

    const serverEntry = path.join(currentDir, 'server.js');
    if (!existsSync(serverEntry)) {
      throw new Error('Extracted client archive is missing server.js.');
    }

    writeFileSync(path.join(currentDir, 'client-version.txt'), `${manifest.version}\n`, 'utf8');
    rmSync(tempTarball, { force: true });
    rmSync(lastDir, { recursive: true, force: true });

    return {
      serverDir: currentDir,
      version: manifest.version,
      updated: true,
    };
  } catch (err) {
    rmSync(tempTarball, { force: true });
    rmSync(currentDir, { recursive: true, force: true });
    if (movedToLast && existsSync(lastDir)) {
      try {
        renameSync(lastDir, currentDir);
      } catch {
        // Best-effort rollback; preserve original error.
      }
    }
    throw err;
  }
}

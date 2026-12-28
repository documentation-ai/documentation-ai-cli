import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import chokidar, { type FSWatcher } from 'chokidar';

import { ensureClient } from '../client/client-manager.js';
import { CLI_NAME } from '../config/brand.js';
import { checkForUpdateNotice } from '../utils/notifier.js';
import { openBrowser, shouldOpenBrowser } from '../utils/open-browser.js';
import { findAvailablePort } from '../utils/port.js';

export type InvalidationKind = 'config' | 'content' | 'asset';

export interface DevCommandOptions {
  port?: number;
  host?: boolean;
  noOpen?: boolean;
  localClient?: string;
}

const DEFAULT_PORT = 3000;
const HEALTH_TIMEOUT_MS = 15_000;
const HEALTH_POLL_INTERVAL_MS = 150;
const INVALIDATE_DEBOUNCE_MS = 80;
const IGNORED_NAMES = new Set(['.git', 'node_modules', '.next', '.DS_Store', 'current-last']);
const TEMP_FILE_RE = /\.(?:tmp|swp|swx)$|~$|(?:^|\/)\.#/;
const CONFIG_EXT_RE = /\.(?:yaml|yml|json|graphql|gql)$/i;
const CONTENT_EXT_RE = /\.(?:mdx|md)$/i;
const ASSET_EXT_RE = /\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|avif|bmp|tiff?|mp4|webm|mov|pdf|woff2?|ttf|otf|eot)$/i;

function toPosixPath(relativePath: string): string {
  return relativePath.split(path.sep).join('/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function isIgnoredWorkspacePath(relativePath: string): boolean {
  const posix = toPosixPath(relativePath);
  if (!posix) return false;
  const segments = posix.split('/');
  if (segments.some((segment) => IGNORED_NAMES.has(segment))) {
    return true;
  }
  return TEMP_FILE_RE.test(posix);
}

export function classifyWorkspacePath(relativePath: string): InvalidationKind | null {
  const posix = toPosixPath(relativePath);
  if (!posix || isIgnoredWorkspacePath(posix)) {
    return null;
  }
  if (posix === 'documentation.json' || CONFIG_EXT_RE.test(posix)) {
    return 'config';
  }
  if (CONTENT_EXT_RE.test(posix) || posix.startsWith('snippets/')) {
    return 'content';
  }
  if (ASSET_EXT_RE.test(posix)) {
    return 'asset';
  }
  return null;
}

export function validateWorkspaceDirectory(directory: string): {
  docsDir: string;
  configPath: string;
} {
  const docsDir = path.resolve(directory);
  const configPath = path.join(docsDir, 'documentation.json');
  if (!existsSync(configPath)) {
    throw new Error(`No documentation.json found in ${docsDir}.`);
  }

  let raw: string;
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to read ${configPath}: ${detail}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${configPath}: ${detail}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid documentation.json in ${docsDir}: root value must be a JSON object.`);
  }

  return { docsDir, configPath };
}

export async function waitForServerHealth(
  port: number,
  options: {
    timeoutMs?: number;
    pollIntervalMs?: number;
    fetchImpl?: typeof fetch;
    hasChildExited?: () => boolean;
  } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? HEALTH_POLL_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = Date.now() + timeoutMs;
  const urls = [
    `http://127.0.0.1:${port}/_dai/api/health`,
    `http://127.0.0.1:${port}/api/health`,
  ];

  while (Date.now() < deadline) {
    if (options.hasChildExited?.()) {
      return false;
    }

    for (const url of urls) {
      try {
        const response = await fetchImpl(url, { headers: { 'Cache-Control': 'no-cache' } });
        if (response.ok) {
          return true;
        }
      } catch {
        // Server not accepting connections yet.
      }
    }

    if (options.hasChildExited?.()) {
      return false;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining)));
  }

  return false;
}

export async function sendInvalidation(options: {
  port: number;
  token: string;
  kind: InvalidationKind;
  path: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `http://127.0.0.1:${options.port}/_dai/api/local-invalidate`;
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.token}`,
      },
      body: JSON.stringify({
        kind: options.kind,
        path: toPosixPath(options.path),
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function createInvalidationDebouncer(options: {
  delayMs?: number;
  send: (payload: { kind: InvalidationKind; path: string }) => void | Promise<unknown>;
}) {
  const delayMs = options.delayMs ?? INVALIDATE_DEBOUNCE_MS;
  const timers = new Map<string, NodeJS.Timeout>();

  return {
    schedule(kind: InvalidationKind, relPath: string): void {
      const normalized = toPosixPath(relPath);
      const existing = timers.get(normalized);
      if (existing) {
        clearTimeout(existing);
      }
      const timer = setTimeout(() => {
        timers.delete(normalized);
        void options.send({ kind, path: normalized });
      }, delayMs);
      timers.set(normalized, timer);
    },
    cancelAll(): void {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    },
  };
}

function getLanIp(): string | null {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        return entry.address;
      }
    }
  }
  return null;
}

function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }, 3000);
    forceTimer.unref();

    child.once('exit', () => {
      clearTimeout(forceTimer);
      resolve();
    });

    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

export async function runDevCommand(
  directory: string | undefined,
  options: DevCommandOptions = {},
): Promise<number> {
  const requestedDir = directory ?? process.cwd();
  let docsDir: string;
  try {
    ({ docsDir } = validateWorkspaceDirectory(requestedDir));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const requestedPort = options.port ?? DEFAULT_PORT;
  const host = Boolean(options.host);

  let client: Awaited<ReturnType<typeof ensureClient>>;
  try {
    client = await ensureClient({
      localClientPath: options.localClient,
      logger: {
        info: (message) => console.log(message),
        warn: (message) => console.warn(message),
      },
    });
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let resolvedPort: number;
  try {
    resolvedPort = await findAvailablePort(requestedPort, { host, maxAttempts: 21 });
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  if (resolvedPort !== requestedPort) {
    console.log(`Port ${requestedPort} is in use; using port ${resolvedPort} instead.`);
  }

  const localToken = randomUUID();
  const serverEntry = path.join(client.serverDir, 'server.js');

  const child = spawn(process.execPath, [serverEntry], {
    cwd: client.serverDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DOCAI_LOCAL_MODE: '1',
      DOCAI_WORKSPACE_DIR: docsDir,
      DOCAI_LOCAL_TOKEN: localToken,
      PORT: String(resolvedPort),
      HOSTNAME: host ? '0.0.0.0' : '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuffer = '';
  let childExited = false;
  let childExitCode: number | null = null;

  child.stderr?.on('data', (chunk: Buffer | string) => {
    const text = chunk.toString();
    stderrBuffer += text;
    if (stderrBuffer.length > 16_384) {
      stderrBuffer = stderrBuffer.slice(-16_384);
    }
  });

  child.stdout?.on('data', () => {
    // Drain stdout so the child never blocks on a full pipe buffer.
  });

  child.once('exit', (code) => {
    childExited = true;
    childExitCode = code;
  });

  const healthy = await waitForServerHealth(resolvedPort, {
    timeoutMs: HEALTH_TIMEOUT_MS,
    pollIntervalMs: HEALTH_POLL_INTERVAL_MS,
    hasChildExited: () => childExited,
  });

  if (!healthy) {
    await terminateChild(child);
    if (stderrBuffer.trim()) {
      console.error(stderrBuffer.trim());
    }
    if (childExited) {
      console.error(
        `Error: preview server exited early (code ${childExitCode ?? 'unknown'}) before becoming ready.`,
      );
    } else {
      console.error(
        `Error: preview server did not respond to health check on port ${resolvedPort} within ${HEALTH_TIMEOUT_MS / 1000}s.`,
      );
    }
    return 1;
  }

  const localUrl = `http://localhost:${resolvedPort}`;
  console.log(`\n  ${CLI_NAME} dev server ready (client: ${client.version})\n`);
  console.log(`  Local:    ${localUrl}`);
  if (host) {
    const lanIp = getLanIp();
    if (lanIp) {
      console.log(`  Network:  http://${lanIp}:${resolvedPort}`);
    }
  }
  console.log(`  Watching: ${docsDir}\n`);

  if (shouldOpenBrowser(Boolean(options.noOpen))) {
    openBrowser(localUrl);
  }

  void checkForUpdateNotice().catch(() => {});

  const debouncer = createInvalidationDebouncer({
    delayMs: INVALIDATE_DEBOUNCE_MS,
    send: async ({ kind, path: relPath }) => {
      const ok = await sendInvalidation({
        port: resolvedPort,
        token: localToken,
        kind,
        path: relPath,
      });
      if (ok) {
        console.log(`  reloaded (${kind}): ${relPath}`);
      }
    },
  });

  const watcher: FSWatcher = chokidar.watch(docsDir, {
    ignoreInitial: true,
    persistent: true,
    ignored: (filePath) => {
      const rel = path.relative(docsDir, filePath);
      if (!rel || rel.startsWith('..')) return false;
      return isIgnoredWorkspacePath(rel);
    },
  });

  const onFsEvent = (filePath: string) => {
    const rel = path.relative(docsDir, filePath);
    if (!rel || rel.startsWith('..')) return;
    const kind = classifyWorkspacePath(rel);
    if (!kind) return;
    debouncer.schedule(kind, rel);
  };

  watcher.on('add', onFsEvent);
  watcher.on('change', onFsEvent);
  watcher.on('unlink', onFsEvent);

  return new Promise<number>((resolve) => {
    let shuttingDown = false;

    const cleanup = async (exitCode: number) => {
      if (shuttingDown) return;
      shuttingDown = true;
      process.off('SIGINT', onSigInt);
      process.off('SIGTERM', onSigTerm);
      debouncer.cancelAll();
      await watcher.close().catch(() => {});
      await terminateChild(child);
      resolve(exitCode);
    };

    const onSigInt = () => {
      void cleanup(0);
    };
    const onSigTerm = () => {
      void cleanup(0);
    };

    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);

    child.once('exit', (code) => {
      if (!shuttingDown) {
        if (stderrBuffer.trim() && code !== 0) {
          console.error(stderrBuffer.trim());
        }
        void cleanup(code ?? 0);
      }
    });
  });
}

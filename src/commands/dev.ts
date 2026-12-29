import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import chokidar, { type FSWatcher } from 'chokidar';

import { ensureClient } from '../client/client-manager.js';
import { CLI_NAME, getCliVersion, getSpecCacheDir } from '../config/brand.js';
import { getErrorMessage } from '../utils/errors.js';
import { findNewerVersion } from '../utils/notifier.js';
import { openBrowser, shouldOpenBrowser } from '../utils/open-browser.js';
import { findAvailablePort } from '../utils/port.js';
import {
  printPreviewReady,
  printProblem,
  printReload,
  printShortcuts,
  printUpdateNotice,
} from '../utils/preview-screen.js';
import { dim, isInteractive, printError, withProgress } from '../utils/terminal.js';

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
const MAX_ERROR_OUTPUT_LENGTH = 16_384;
/** SIGHUP is the terminal closing; without it the preview server would keep running. */
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** Hidden files and folders, installed packages, and what editors write while saving. */
const IGNORED_PATH_RE = /(?:^|\/)(?:\.|node_modules(?:\/|$))|\.(?:tmp|swp|swx)$|~$/;

/** The only settings of this shell the preview gets, so a key in it can't connect the preview to a cloud service. */
const PREVIEW_ENV_KEYS = [
  'PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LANG',
  'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS',
];

export function createPreviewEnv(shellEnv: NodeJS.ProcessEnv, settings: Record<string, string>): NodeJS.ProcessEnv {
  const passedOn = PREVIEW_ENV_KEYS.filter((key) => shellEnv[key] !== undefined).map((key) => [key, shellEnv[key]]);
  return { ...Object.fromEntries(passedOn), ...settings, NODE_ENV: 'production' };
}

function toPosixPath(relativePath: string): string {
  return relativePath.split(path.sep).join('/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function isIgnoredWorkspacePath(relativePath: string): boolean {
  return IGNORED_PATH_RE.test(toPosixPath(relativePath));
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
    throw new Error(`Unable to read ${configPath}: ${getErrorMessage(err)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${getErrorMessage(err)}`);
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

export interface WorkspaceStatus {
  ok: boolean;
  /** What the changed file is to the site, such as `content`; missing when the site doesn't use it. */
  kind?: string | null;
  /** What is wrong with the whole site, such as a spec that can't be read. */
  problem?: string | null;
  /** What is wrong with the changed page, such as a tag that is never closed. */
  pageProblem?: string | null;
}

/** Tells the preview that a file changed; without a path, only asks what is wrong with the workspace. */
export async function requestWorkspaceStatus(options: {
  port: number;
  token: string;
  changedPath?: string;
}): Promise<WorkspaceStatus> {
  try {
    const response = await fetch(`http://127.0.0.1:${options.port}/_dai/api/local-invalidate`, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.token}` },
      ...(options.changedPath !== undefined && {
        method: 'POST',
        body: JSON.stringify({ path: options.changedPath }),
      }),
    });
    if (!response.ok) return { ok: false };
    const { kind, problem, pageProblem } = (await response.json()) as Omit<WorkspaceStatus, 'ok'>;
    return { ok: true, kind, problem, pageProblem };
  } catch {
    return { ok: false };
  }
}

export function createInvalidationDebouncer(options: {
  delayMs?: number;
  send: (changedPath: string) => void | Promise<unknown>;
}) {
  const delayMs = options.delayMs ?? INVALIDATE_DEBOUNCE_MS;
  const timers = new Map<string, NodeJS.Timeout>();

  return {
    schedule(relPath: string): void {
      const normalized = toPosixPath(relPath);
      clearTimeout(timers.get(normalized));
      const timer = setTimeout(() => {
        timers.delete(normalized);
        void options.send(normalized);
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

/** Runs `actions[key]` for each key press until the returned function gives the keyboard back. */
function listenForKeys(actions: Record<string, () => void>): () => void {
  const { stdin } = process;
  const onKeys = (keys: Buffer) => {
    for (const key of keys.toString()) actions[key.toLowerCase()]?.();
  };
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on('data', onKeys);
  return () => {
    stdin.off('data', onKeys);
    stdin.setRawMode(false);
    stdin.pause();
  };
}

/** This computer's addresses on every network it is on: Wi-Fi, but also a VPN or Docker, which nothing tells apart. */
function getNetworkAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address);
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

interface PreviewServer {
  child: ChildProcess;
  /** The last error output, for when the server stops by itself. */
  readErrorOutput: () => string;
}

function startPreviewServer(options: {
  clientDir: string;
  docsDir: string;
  port: number;
  host: boolean;
  token: string;
}): PreviewServer {
  const child = spawn(process.execPath, [path.join(options.clientDir, 'server.js')], {
    cwd: options.clientDir,
    env: createPreviewEnv(process.env, {
      DOCAI_LOCAL_MODE: '1',
      DOCAI_WORKSPACE_DIR: options.docsDir,
      DOCAI_LOCAL_TOKEN: options.token,
      DOCAI_SPEC_CACHE_DIR: getSpecCacheDir(),
      // The App requires one to start. A preview has no sign-in, so nobody ever holds a session for it.
      SESSION_SECRET: randomUUID(),
      PORT: String(options.port),
      HOSTNAME: options.host ? '0.0.0.0' : '127.0.0.1',
    }),
    // Its log is left out: a pipe nobody reads fills up and blocks the server.
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let errorOutput = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    errorOutput = (errorOutput + chunk.toString()).slice(-MAX_ERROR_OUTPUT_LENGTH);
  });
  return { child, readErrorOutput: () => errorOutput.trim() };
}

/** Starts the server and waits until it answers; throws with its error output when it doesn't. */
async function startHealthyPreviewServer(options: Parameters<typeof startPreviewServer>[0]): Promise<PreviewServer> {
  const server = startPreviewServer(options);
  const hasExited = () => server.child.exitCode !== null || server.child.signalCode !== null;
  if (await waitForServerHealth(options.port, { hasChildExited: hasExited })) return server;

  const reason = hasExited()
    ? `The preview stopped while starting (code ${server.child.exitCode ?? server.child.signalCode}).`
    : `The preview did not answer on port ${options.port} within ${HEALTH_TIMEOUT_MS / 1000} seconds.`;
  await terminateChild(server.child);
  throw new Error([reason, server.readErrorOutput()].filter(Boolean).join('\n'));
}

/** Prints what each saved file did to the preview. A problem with the site is only repeated for a file that could fix it. */
function createChangeReporter(server: { port: number; token: string }) {
  const brokenPages = new Set<string>();
  let siteProblem: string | null = null;

  return async (changedPath?: string): Promise<void> => {
    const startedAt = Date.now();
    const { ok, kind, problem = null, pageProblem } = await requestWorkspaceStatus({ ...server, changedPath });
    if (!ok) {
      if (changedPath) printProblem(`Could not reload ${changedPath}`);
      return;
    }

    const isSiteFixed = siteProblem !== null && problem === null;
    const isProblemNews = problem !== null && (problem !== siteProblem || kind === 'config');
    siteProblem = problem;
    if (isProblemNews) printProblem(problem);
    if (!changedPath || !kind) return;

    if (pageProblem) {
      brokenPages.add(changedPath);
      printProblem(pageProblem);
    } else if (!isProblemNews) {
      printReload(changedPath, kind, Date.now() - startedAt, brokenPages.delete(changedPath) || isSiteFixed);
    }
  };
}

function watchWorkspace(docsDir: string, onChange: (relativePath: string) => void): FSWatcher {
  const toRelativePath = (filePath: string) => path.relative(docsDir, filePath);
  const watcher = chokidar.watch(docsDir, {
    ignoreInitial: true,
    ignored: (filePath) => isIgnoredWorkspacePath(toRelativePath(filePath)),
  });
  for (const event of ['add', 'change', 'unlink'] as const) {
    watcher.on(event, (filePath) => onChange(toRelativePath(filePath)));
  }
  return watcher;
}

export async function runDevCommand(
  directory: string | undefined,
  options: DevCommandOptions = {},
): Promise<number> {
  const startedAt = Date.now();
  const host = Boolean(options.host);
  const requestedPort = options.port ?? DEFAULT_PORT;
  const token = randomUUID();
  // Asked for while the preview starts, so it never waits for npm.
  const newerVersion = findNewerVersion();

  let docsDir: string;
  let port: number;
  let server: PreviewServer;
  try {
    ({ docsDir } = validateWorkspaceDirectory(directory ?? process.cwd()));
    ({ port, server } = await withProgress(
      'Starting your preview',
      async () => {
        const [clientDir, availablePort] = await Promise.all([
          ensureClient({ localClientPath: options.localClient }),
          findAvailablePort(requestedPort, { host }),
        ]);
        const started = await startHealthyPreviewServer({ clientDir, docsDir, port: availablePort, host, token });
        return { port: availablePort, server: started };
      },
      { withWordmark: true },
    ));
  } catch (error) {
    printError(getErrorMessage(error));
    return 1;
  }

  const localUrl = `http://localhost:${port}`;
  if (port !== requestedPort) console.log(dim(`  Port ${requestedPort} is in use, so this preview is on ${port}.\n`));
  printPreviewReady({
    localUrl,
    networkUrls: host ? getNetworkAddresses().map((address) => `http://${address}:${port}`) : null,
    docsDir,
    startupMs: Date.now() - startedAt,
  });

  if (shouldOpenBrowser(Boolean(options.noOpen))) openBrowser(localUrl);

  const hasKeyboard = isInteractive && Boolean(process.stdin.isTTY);
  if (hasKeyboard) printShortcuts();

  const reportChange = createChangeReporter({ port, token });
  const debouncer = createInvalidationDebouncer({ send: reportChange });
  const watcher = watchWorkspace(docsDir, debouncer.schedule);

  const showUpdateNotice = async () => {
    const version = await newerVersion;
    if (version) printUpdateNotice(getCliVersion(), version);
  };
  void showUpdateNotice();
  void reportChange();

  return new Promise<number>((resolve) => {
    let isShuttingDown = false;
    const shutDown = async (exitCode: number) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      for (const signal of SHUTDOWN_SIGNALS) process.off(signal, quit);
      stopListening?.();
      debouncer.cancelAll();
      await Promise.all([watcher.close(), terminateChild(server.child)]);
      resolve(exitCode);
    };
    const quit = () => void shutDown(0);

    const stopListening = hasKeyboard
      ? listenForKeys({ o: () => openBrowser(localUrl), c: () => console.clear(), q: quit, '\x03': quit })
      : undefined;
    for (const signal of SHUTDOWN_SIGNALS) process.on(signal, quit);

    server.child.once('exit', (code) => {
      if (isShuttingDown) return;
      printError(`The preview stopped unexpectedly. Run ${CLI_NAME} dev again.`);
      if (server.readErrorOutput()) console.error(server.readErrorOutput());
      void shutDown(code || 1);
    });
  });
}

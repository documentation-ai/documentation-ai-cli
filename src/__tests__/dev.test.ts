import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createInvalidationDebouncer,
  createPreviewEnv,
  isIgnoredWorkspacePath,
  requestWorkspaceStatus,
  runDevCommand,
  validateWorkspaceDirectory,
  waitForServerHealth,
} from '../commands/dev.js';
import { findAvailablePort } from '../utils/port.js';

const tempDirs: string[] = [];
const servers: Array<http.Server | net.Server> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('dev helpers', () => {
  it('ignores hidden files, packages and editor files, and nothing else', () => {
    for (const filePath of [
      '.git/HEAD', '.next/server/app.js', '.DS_Store', '.env', 'guides/.#intro.mdx',
      'node_modules/foo/index.js', 'apis/node_modules', 'intro.mdx.tmp', 'intro.mdx.swp', 'intro.mdx~',
    ]) {
      expect(isIgnoredWorkspacePath(filePath), filePath).toBe(true);
    }
    for (const filePath of ['', 'documentation.json', 'guides/intro.mdx', 'audio/hello.mp3', 'my_node_modules/a.mdx']) {
      expect(isIgnoredWorkspacePath(filePath), filePath).toBe(false);
    }
  });

  it("keeps this shell's keys away from the preview", () => {
    const shellEnv = { PATH: '/bin', NODE_ENV: 'development', TINYBIRD_TOKEN: 'key', UPSTASH_REDIS_REST_URL: 'https://x' };
    expect(createPreviewEnv(shellEnv, { PORT: '3000' })).toEqual({ PATH: '/bin', PORT: '3000', NODE_ENV: 'production' });
  });

  it('validates documentation.json existence and JSON shape', () => {
    const empty = makeTempDir('dai-docs-empty-');
    expect(() => validateWorkspaceDirectory(empty)).toThrow(/No documentation\.json/);

    const badJson = makeTempDir('dai-docs-bad-');
    writeFileSync(path.join(badJson, 'documentation.json'), '{ invalid', 'utf8');
    expect(() => validateWorkspaceDirectory(badJson)).toThrow(/Invalid JSON/);

    const arrayJson = makeTempDir('dai-docs-arr-');
    writeFileSync(path.join(arrayJson, 'documentation.json'), '[]', 'utf8');
    expect(() => validateWorkspaceDirectory(arrayJson)).toThrow(/JSON object/);

    const valid = makeTempDir('dai-docs-ok-');
    writeFileSync(path.join(valid, 'documentation.json'), '{"name":"Docs"}', 'utf8');
    expect(validateWorkspaceDirectory(valid).docsDir).toBe(path.resolve(valid));
  });

  it('returns exit code 1 when documentation.json is missing', async () => {
    const empty = makeTempDir('dai-dev-missing-');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const code = await runDevCommand(empty, { noOpen: true });
      expect(code).toBe(1);
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('documentation.json'));
    } finally {
      spy.mockRestore();
    }
  });

  it('probes past occupied TCP ports automatically', async () => {
    const blocker = net.createServer();
    servers.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const addr = blocker.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');

    const picked = await findAvailablePort(addr.port, { host: false, maxAttempts: 21 });
    expect(picked).toBeGreaterThan(addr.port);
    expect(picked).toBeLessThanOrEqual(addr.port + 20);
  });

  it('skips a port another app holds on every address', async () => {
    const blocker = net.createServer();
    servers.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(0, '::', resolve));
    const addr = blocker.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');

    expect(await findAvailablePort(addr.port)).toBeGreaterThan(addr.port);
  });

  it('debounces rapid edits per path without dropping distinct paths', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const debouncer = createInvalidationDebouncer({
        delayMs: 80,
        send: (changedPath) => {
          calls.push(changedPath);
        },
      });

      debouncer.schedule('intro.mdx');
      debouncer.schedule('intro.mdx');
      debouncer.schedule('documentation.json');

      vi.advanceTimersByTime(79);
      expect(calls).toHaveLength(0);

      vi.advanceTimersByTime(2);
      expect(calls).toEqual(['intro.mdx', 'documentation.json']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a changed file to the preview, and only asks for the status without one', async () => {
    const received: Array<{ method?: string; auth?: string; url?: string; body: string }> = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push({ method: req.method, auth: req.headers.authorization, url: req.url, body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ kind: 'content', problem: 'guides/intro.mdx: Unclosed tag' }));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');

    const preview = { port: addr.port, token: 'secret-token-123' };
    expect(await requestWorkspaceStatus({ ...preview, changedPath: 'guides/intro.mdx' })).toEqual({
      ok: true,
      kind: 'content',
      problem: 'guides/intro.mdx: Unclosed tag',
    });
    await requestWorkspaceStatus(preview);

    const request = { auth: 'Bearer secret-token-123', url: '/_dai/api/local-invalidate' };
    expect(received).toEqual([
      { ...request, method: 'POST', body: '{"path":"guides/intro.mdx"}' },
      { ...request, method: 'GET', body: '' },
    ]);
  });

  it('falls back to /api/health when /_dai/api/health returns 404', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200).end('ok');
        return;
      }
      res.writeHead(404).end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');

    const healthy = await waitForServerHealth(addr.port, {
      timeoutMs: 1000,
      pollIntervalMs: 50,
    });
    expect(healthy).toBe(true);
  });

  it('stops health polling immediately when child exits early', async () => {
    const started = Date.now();
    const healthy = await waitForServerHealth(1, {
      timeoutMs: 5000,
      pollIntervalMs: 50,
      hasChildExited: () => true,
    });
    expect(healthy).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

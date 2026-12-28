import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  classifyWorkspacePath,
  createInvalidationDebouncer,
  isIgnoredWorkspacePath,
  runDevCommand,
  sendInvalidation,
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
  it('classifies workspace paths accurately', () => {
    expect(classifyWorkspacePath('documentation.json')).toBe('config');
    expect(classifyWorkspacePath('openapi.yaml')).toBe('config');
    expect(classifyWorkspacePath('apis/spec.yml')).toBe('config');
    expect(classifyWorkspacePath('schema.graphql')).toBe('config');
    expect(classifyWorkspacePath('queries/getUser.gql')).toBe('config');
    expect(classifyWorkspacePath('meta.json')).toBe('config');

    expect(classifyWorkspacePath('introduction.mdx')).toBe('content');
    expect(classifyWorkspacePath('guides/start.md')).toBe('content');
    expect(classifyWorkspacePath('snippets/callout.jsx')).toBe('content');
    expect(classifyWorkspacePath('snippets/nested/banner.mdx')).toBe('content');

    expect(classifyWorkspacePath('styles/custom.css')).toBe('asset');
    expect(classifyWorkspacePath('scripts/widget.js')).toBe('asset');
    expect(classifyWorkspacePath('scripts/mod.mjs')).toBe('asset');
    expect(classifyWorkspacePath('images/logo.svg')).toBe('asset');
    expect(classifyWorkspacePath('images/hero.png')).toBe('asset');
    expect(classifyWorkspacePath('fonts/inter.woff2')).toBe('asset');

    expect(classifyWorkspacePath('.git/HEAD')).toBeNull();
    expect(classifyWorkspacePath('node_modules/foo/index.js')).toBeNull();
    expect(classifyWorkspacePath('.next/server/app.js')).toBeNull();
    expect(classifyWorkspacePath('.DS_Store')).toBeNull();
    expect(classifyWorkspacePath('intro.mdx.tmp')).toBeNull();
    expect(classifyWorkspacePath('intro.mdx.swp')).toBeNull();
    expect(isIgnoredWorkspacePath('.git/config')).toBe(true);
    expect(isIgnoredWorkspacePath('guides/intro.mdx')).toBe(false);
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

  it('debounces rapid edits per path without dropping distinct paths', async () => {
    vi.useFakeTimers();
    try {
      const calls: Array<{ kind: string; path: string }> = [];
      const debouncer = createInvalidationDebouncer({
        delayMs: 80,
        send: (payload) => {
          calls.push(payload);
        },
      });

      debouncer.schedule('content', 'intro.mdx');
      debouncer.schedule('content', 'intro.mdx');
      debouncer.schedule('config', 'documentation.json');

      vi.advanceTimersByTime(79);
      expect(calls).toHaveLength(0);

      vi.advanceTimersByTime(2);
      expect(calls).toEqual([
        { kind: 'content', path: 'intro.mdx' },
        { kind: 'config', path: 'documentation.json' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends loopback invalidation POST with bearer token and JSON body', async () => {
    const received: Array<{ auth?: string; url?: string; body: unknown }> = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push({
          auth: req.headers.authorization,
          url: req.url,
          body: JSON.parse(body),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');

    const ok = await sendInvalidation({
      port: addr.port,
      token: 'secret-token-123',
      kind: 'content',
      path: 'guides/intro.mdx',
    });

    expect(ok).toBe(true);
    expect(received).toEqual([
      {
        auth: 'Bearer secret-token-123',
        url: '/_dai/api/local-invalidate',
        body: { kind: 'content', path: 'guides/intro.mdx' },
      },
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

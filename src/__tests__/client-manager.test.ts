import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type ClientManifest,
  ensureClient,
  fetchManifest,
  getInstalledClientVersion,
  validateManifest,
} from '../client/client-manager.js';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildClientTarball(version: string): { buffer: Buffer; sha256: string } {
  const stage = makeTempDir('dai-stage-');
  const outDir = makeTempDir('dai-tar-');
  const tarPath = path.join(outDir, 'dai-client.tar.gz');
  writeFileSync(path.join(stage, 'server.js'), `// client ${version}\n`, 'utf8');
  writeFileSync(path.join(stage, 'client-version.txt'), `${version}\n`, 'utf8');
  execFileSync('tar', ['-czf', tarPath, '-C', stage, '.']);
  const buffer = readFileSync(tarPath);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256 };
}

async function startMockCdn(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Unexpected server address');
  }
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('client-manager', () => {
  it('resolves --local-client when server.js exists and rejects when missing', async () => {
    const localDir = makeTempDir('dai-local-');
    writeFileSync(path.join(localDir, 'server.js'), 'console.log("ok");\n', 'utf8');

    const resolved = await ensureClient({ localClientPath: localDir });
    expect(resolved).toEqual({
      serverDir: path.resolve(localDir),
      version: 'local',
      updated: false,
    });

    const emptyDir = makeTempDir('dai-empty-');
    await expect(ensureClient({ localClientPath: emptyDir })).rejects.toThrow(
      /server\.js/,
    );
  });

  it('validates manifest contractVersion and fields', () => {
    expect(() => validateManifest(null)).toThrow(/JSON object/);
    expect(() =>
      validateManifest({
        contractVersion: 2,
        version: '1.0.0',
        tarballUrl: 'https://example.com/a.tar.gz',
        sha256: 'a'.repeat(64),
        sizeBytes: 123,
      }),
    ).toThrow(/contract version/);
    expect(() =>
      validateManifest({
        contractVersion: 1,
        version: '1.0.0',
        tarballUrl: 'https://example.com/a.tar.gz',
        sha256: 'not-a-hash',
        sizeBytes: 123,
      }),
    ).toThrow(/sha256/);
  });

  it('downloads, verifies sha256, extracts client, and reuses cached version', async () => {
    const daiHome = makeTempDir('dai-home-');
    const env: NodeJS.ProcessEnv = { DAI_HOME: daiHome };
    const { buffer, sha256 } = buildClientTarball('1.0.0');

    let downloadCount = 0;
    const cdnUrl = await startMockCdn((req, res) => {
      if (req.url === '/v1/latest.json') {
        const manifest: ClientManifest = {
          contractVersion: 1,
          version: '1.0.0',
          tarballUrl: `${cdnUrl}/client/1.0.0/dai-client.tar.gz`,
          sha256,
          sizeBytes: buffer.byteLength,
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }
      if (req.url === '/client/1.0.0/dai-client.tar.gz') {
        downloadCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(buffer);
        return;
      }
      res.writeHead(404).end();
    });

    const first = await ensureClient({ env: { ...env, DAI_CDN_URL: cdnUrl } });
    expect(first.updated).toBe(true);
    expect(first.version).toBe('1.0.0');
    expect(existsSync(path.join(first.serverDir, 'server.js'))).toBe(true);
    expect(readFileSync(path.join(first.serverDir, 'client-version.txt'), 'utf8').trim()).toBe('1.0.0');
    expect(getInstalledClientVersion(env)).toBe('1.0.0');
    expect(downloadCount).toBe(1);

    // Second call hits cache without re-downloading.
    const second = await ensureClient({ env: { ...env, DAI_CDN_URL: cdnUrl } });
    expect(second.updated).toBe(false);
    expect(second.version).toBe('1.0.0');
    expect(downloadCount).toBe(1);
    expect(existsSync(path.join(daiHome, 'client', 'current-last'))).toBe(false);
  });

  it('rolls back to previous client on SHA-256 mismatch', async () => {
    const daiHome = makeTempDir('dai-home-');
    const currentDir = path.join(daiHome, 'client', 'current');
    mkdirSync(currentDir, { recursive: true });
    writeFileSync(path.join(currentDir, 'server.js'), '// v1.0.0\n', 'utf8');
    writeFileSync(path.join(currentDir, 'client-version.txt'), '1.0.0\n', 'utf8');

    const { buffer } = buildClientTarball('2.0.0');
    const cdnUrl = await startMockCdn((req, res) => {
      if (req.url === '/v1/latest.json') {
        const manifest: ClientManifest = {
          contractVersion: 1,
          version: '2.0.0',
          tarballUrl: `${cdnUrl}/client/2.0.0/dai-client.tar.gz`,
          sha256: '0'.repeat(64),
          sizeBytes: buffer.byteLength,
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }
      if (req.url === '/client/2.0.0/dai-client.tar.gz') {
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(buffer);
        return;
      }
      res.writeHead(404).end();
    });

    await expect(
      ensureClient({ env: { DAI_HOME: daiHome, DAI_CDN_URL: cdnUrl } }),
    ).rejects.toThrow(/SHA-256 mismatch/);

    // Original v1.0.0 must remain intact after rollback.
    expect(getInstalledClientVersion({ DAI_HOME: daiHome })).toBe('1.0.0');
    expect(readFileSync(path.join(currentDir, 'server.js'), 'utf8')).toContain('v1.0.0');
    expect(existsSync(path.join(daiHome, 'client', 'current-last'))).toBe(false);
  });

  it('rolls back to previous client on corrupt tarball', async () => {
    const daiHome = makeTempDir('dai-home-');
    const currentDir = path.join(daiHome, 'client', 'current');
    mkdirSync(currentDir, { recursive: true });
    writeFileSync(path.join(currentDir, 'server.js'), '// v1.0.0\n', 'utf8');
    writeFileSync(path.join(currentDir, 'client-version.txt'), '1.0.0\n', 'utf8');

    const garbage = Buffer.from('not a valid tar.gz archive');
    const garbageSha = createHash('sha256').update(garbage).digest('hex');
    const cdnUrl = await startMockCdn((req, res) => {
      if (req.url === '/v1/latest.json') {
        const manifest: ClientManifest = {
          contractVersion: 1,
          version: '2.0.0',
          tarballUrl: `${cdnUrl}/client/2.0.0/dai-client.tar.gz`,
          sha256: garbageSha,
          sizeBytes: garbage.byteLength,
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(garbage);
    });

    await expect(
      ensureClient({ env: { DAI_HOME: daiHome, DAI_CDN_URL: cdnUrl } }),
    ).rejects.toThrow(/Failed to extract/);

    expect(getInstalledClientVersion({ DAI_HOME: daiHome })).toBe('1.0.0');
    expect(readFileSync(path.join(currentDir, 'server.js'), 'utf8')).toContain('v1.0.0');
  });

  it('falls back to cached client when manifest fetch fails, and throws when uncached', async () => {
    const daiHome = makeTempDir('dai-home-');
    const currentDir = path.join(daiHome, 'client', 'current');
    const warn = vi.fn();

    const failingFetch: typeof fetch = vi.fn(async () => {
      throw new Error('network down');
    });

    // No cached client yet -> throws.
    await expect(
      ensureClient({
        env: { DAI_HOME: daiHome, DAI_CDN_URL: 'http://127.0.0.1:9' },
        fetchImpl: failingFetch,
        logger: { warn },
      }),
    ).rejects.toThrow(/no cached client/);

    // With cached client -> warns and returns offline fallback.
    mkdirSync(currentDir, { recursive: true });
    writeFileSync(path.join(currentDir, 'server.js'), '// cached\n', 'utf8');
    writeFileSync(path.join(currentDir, 'client-version.txt'), '1.2.3\n', 'utf8');

    const resolved = await ensureClient({
      env: { DAI_HOME: daiHome, DAI_CDN_URL: 'http://127.0.0.1:9' },
      fetchImpl: failingFetch,
      logger: { warn },
    });
    expect(resolved).toEqual({
      serverDir: currentDir,
      version: '1.2.3',
      updated: false,
      offline: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('aborts manifest fetch when timeout elapses', async () => {
    const cdnUrl = await startMockCdn((_req, _res) => {
      // Intentionally never respond.
    });
    await expect(
      fetchManifest({ cdnUrl, timeoutMs: 100 }),
    ).rejects.toThrow();
  });
});

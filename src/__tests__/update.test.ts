import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  detectPackageManager,
  getGlobalInstallCommand,
  runUpdateCommand,
} from '../commands/update.js';
import {
  UPDATE_CHECK_INTERVAL_MS,
  checkForUpdateNotice,
  isNewerVersion,
  readCliConfig,
  writeCliConfig,
} from '../utils/notifier.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildClientTarball(version: string): { buffer: Buffer; sha256: string } {
  const stage = makeTempDir('dai-upd-stage-');
  const out = makeTempDir('dai-upd-tar-');
  const tarPath = path.join(out, 'dai-client.tar.gz');
  writeFileSync(path.join(stage, 'server.js'), `// ${version}\n`, 'utf8');
  execFileSync('tar', ['-czf', tarPath, '-C', stage, '.']);
  const buffer = readFileSync(tarPath);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256 };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('update and notifier', () => {
  it('compares semver versions accurately', () => {
    expect(isNewerVersion('0.2.0', '0.1.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.1', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false);
    expect(isNewerVersion('v0.2.0', '0.1.0')).toBe(true);
    expect(isNewerVersion('invalid', '0.1.0')).toBe(false);
  });

  it('detects package managers and generates global update commands', () => {
    expect(detectPackageManager('/usr/local/lib/node_modules/dai/dist/cli.js')).toBe('npm');
    expect(detectPackageManager('/Users/dev/.local/share/pnpm/global/5/node_modules/dai/dist/cli.js')).toBe('pnpm');
    expect(detectPackageManager('/Users/dev/.config/yarn/global/node_modules/dai/dist/cli.js')).toBe('yarn');
    expect(detectPackageManager('/Users/dev/.bun/install/global/node_modules/dai/dist/cli.js')).toBe('bun');
    expect(detectPackageManager('/Users/dev/work/documentation-ai-cli/dist/cli.js')).toBeNull();

    expect(getGlobalInstallCommand('npm', 'dai').args).toEqual(['install', '-g', 'dai@latest']);
    expect(getGlobalInstallCommand('pnpm', 'dai').args).toEqual(['add', '-g', 'dai@latest']);
    expect(getGlobalInstallCommand('yarn', 'dai').args).toEqual(['global', 'add', 'dai@latest']);
    expect(getGlobalInstallCommand('bun', 'dai').args).toEqual(['add', '-g', 'dai@latest']);
  });

  it('caches npm update checks for 4 hours and respects disable flags', async () => {
    const configDir = makeTempDir('dai-cfg-');
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ version: '0.2.0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    // Disabled via env -> no fetch, no notice.
    const disabledNotice = await checkForUpdateNotice({
      env: { DAI_CONFIG_DIR: configDir, DAI_DISABLE_AUTOUPDATE: '1' },
      currentVersion: '0.1.0',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(disabledNotice).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // First check fetches and persists config.json.
    const notices: string[] = [];
    const now = 1_700_000_000_000;
    const notice = await checkForUpdateNotice({
      env: { DAI_CONFIG_DIR: configDir },
      now,
      currentVersion: '0.1.0',
      fetchImpl: fetchMock as unknown as typeof fetch,
      onNotice: (msg) => notices.push(msg),
    });
    expect(notice).toContain('0.1.0 -> 0.2.0');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readCliConfig(configDir)).toEqual({
      lastUpdateCheck: now,
      latestVersion: '0.2.0',
    });

    // Within 4h window -> reuses cached version without fetching again.
    const cachedNotice = await checkForUpdateNotice({
      env: { DAI_CONFIG_DIR: configDir },
      now: now + UPDATE_CHECK_INTERVAL_MS - 1000,
      currentVersion: '0.1.0',
      fetchImpl: fetchMock as unknown as typeof fetch,
      onNotice: (msg) => notices.push(msg),
    });
    expect(cachedNotice).toContain('0.1.0 -> 0.2.0');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 4h window -> refetches.
    writeCliConfig(configDir, { lastUpdateCheck: now - UPDATE_CHECK_INTERVAL_MS - 1, latestVersion: '0.1.0' });
    await checkForUpdateNotice({
      env: { DAI_CONFIG_DIR: configDir },
      now,
      currentVersion: '0.1.0',
      fetchImpl: fetchMock as unknown as typeof fetch,
      onNotice: () => {},
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('updates both R2 client and global CLI package in runUpdateCommand', async () => {
    const daiHome = makeTempDir('dai-upd-home-');
    const { buffer, sha256 } = buildClientTarball('1.5.0');
    const cdnUrl = 'https://cdn.example.com';

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('registry.npmjs.org')) {
        return new Response(JSON.stringify({ version: '0.2.0' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === `${cdnUrl}/v1/latest.json`) {
        return new Response(
          JSON.stringify({
            contractVersion: 1,
            version: '1.5.0',
            tarballUrl: `${cdnUrl}/client/1.5.0/dai-client.tar.gz`,
            sha256,
            sizeBytes: buffer.byteLength,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === `${cdnUrl}/client/1.5.0/dai-client.tar.gz`) {
        return new Response(new Uint8Array(buffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const runInstall = vi.fn(async () => {});
    const logs: string[] = [];
    const errors: string[] = [];

    const code = await runUpdateCommand({
      env: { DAI_HOME: daiHome, DAI_CDN_URL: cdnUrl },
      fetchImpl: fetchMock as unknown as typeof fetch,
      currentVersion: '0.1.0',
      scriptPath: '/usr/local/lib/node_modules/dai/dist/cli.js',
      runInstall,
      log: (m) => logs.push(m),
      error: (m) => errors.push(m),
    });

    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(runInstall).toHaveBeenCalledWith('npm', ['install', '-g', 'dai@latest']);
    expect(logs.some((line) => line.includes('v1.5.0'))).toBe(true);
    expect(logs.some((line) => line.includes('v0.2.0'))).toBe(true);
  });
});

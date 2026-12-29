import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { detectPackageManager, findOwningProject, runUpdateCommand } from '../commands/update.js';
import { findNewerVersion, isNewerVersion } from '../utils/notifier.js';

const GLOBAL_SCRIPT = '/usr/local/lib/node_modules/@documentation-ai/cli/dist/cli.js';
const respondWithVersion = (version: string) => vi.fn<typeof fetch>(async () => Response.json({ version }));

describe('update', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const readOutput = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.flat().join('\n');

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('compares versions by number', () => {
    expect(isNewerVersion('0.10.0', '0.9.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false);
    expect(isNewerVersion('invalid', '0.1.0')).toBe(false);
  });

  it('asks npm on every check, and stays silent offline or when turned off', async () => {
    const fetchImpl = respondWithVersion('0.2.0');
    expect(await findNewerVersion({ env: {}, currentVersion: '0.1.0', fetchImpl })).toBe('0.2.0');
    expect(await findNewerVersion({ env: {}, currentVersion: '0.2.0', fetchImpl })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    expect(await findNewerVersion({ env: { CI: '1' }, currentVersion: '0.1.0', fetchImpl })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const offlineFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    expect(await findNewerVersion({ env: {}, currentVersion: '0.1.0', fetchImpl: offlineFetch })).toBeNull();
  });

  it('knows the package manager of a global install', () => {
    expect(detectPackageManager(GLOBAL_SCRIPT)).toBe('npm');
    expect(detectPackageManager('/Users/dev/.local/share/pnpm/global/5/node_modules/dai/dist/cli.js')).toBe('pnpm');
    expect(detectPackageManager('/Users/dev/.config/yarn/global/node_modules/dai/dist/cli.js')).toBe('yarn');
    expect(detectPackageManager('/Users/dev/.bun/install/global/node_modules/dai/dist/cli.js')).toBe('bun');
    expect(detectPackageManager('/Users/dev/documentation-ai-cli/dist/cli.js')).toBeNull();
  });

  it('installs the newer version globally, or says how to when that fails', async () => {
    const runInstall = vi.fn(async () => {});
    const options = { scriptPath: GLOBAL_SCRIPT, currentVersion: '0.1.0', fetchImpl: respondWithVersion('0.2.0') };

    expect(await runUpdateCommand({ ...options, runInstall })).toBe(0);
    expect(runInstall).toHaveBeenCalledWith('npm', ['install', '-g', '@documentation-ai/cli@latest']);
    expect(readOutput(logSpy)).toContain('Updated from v0.1.0 to v0.2.0');

    runInstall.mockRejectedValueOnce(new Error('EACCES'));
    expect(await runUpdateCommand({ ...options, runInstall })).toBe(2);
    expect(readOutput(errorSpy)).toContain('npm install -g @documentation-ai/cli@latest');
  });

  it("leaves a project's own copy to the project", async () => {
    const project = mkdtempSync(path.join(os.tmpdir(), 'dai-project-'));
    const scriptPath = path.join(project, 'node_modules/@documentation-ai/cli/dist/cli.js');
    mkdirSync(path.dirname(scriptPath), { recursive: true });
    writeFileSync(path.join(project, 'package.json'), '{}');
    const runInstall = vi.fn(async () => {});

    expect(findOwningProject(scriptPath)).toBe(project);
    expect(findOwningProject(GLOBAL_SCRIPT)).toBeNull();
    const fetchImpl = respondWithVersion('0.2.0');
    expect(await runUpdateCommand({ scriptPath, currentVersion: '0.1.0', fetchImpl, runInstall })).toBe(0);
    expect(runInstall).not.toHaveBeenCalled();
    expect(readOutput(logSpy)).toContain('npm install @documentation-ai/cli@latest');
    rmSync(project, { recursive: true, force: true });
  });
});

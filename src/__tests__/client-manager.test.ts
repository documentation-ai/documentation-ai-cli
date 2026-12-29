import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureClient } from '../client/client-manager.js';

describe('ensureClient', () => {
  let root: string;
  let archivePath: string;
  let env: NodeJS.ProcessEnv;

  const packArchive = (fileName: string, content: string) => {
    const stage = mkdtempSync(path.join(root, 'stage-'));
    writeFileSync(path.join(stage, fileName), content);
    execFileSync('tar', ['-czf', archivePath, '-C', stage, '.']);
  };
  const listClients = () => readdirSync(path.join(root, 'home/client'));

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'dai-client-'));
    archivePath = path.join(root, 'preview.tar.gz');
    env = { DAI_HOME: path.join(root, 'home') };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('unpacks the packaged preview app once per version, beside the ones in use', async () => {
    packArchive('server.js', '// first');
    const [first, sameTime] = await Promise.all([
      ensureClient({ archivePath, cliVersion: '1.0.0', env }),
      ensureClient({ archivePath, cliVersion: '1.0.0', env }),
    ]);
    expect(sameTime).toBe(first);
    expect(existsSync(path.join(first, 'server.js'))).toBe(true);

    const second = await ensureClient({ archivePath, cliVersion: '2.0.0', env });
    expect(listClients().sort()).toEqual([path.basename(first), path.basename(second)].sort());
  });

  it('deletes interrupted unpacks and versions not started in a week', async () => {
    packArchive('server.js', '// app');
    for (const name of ['0.9.0-1', '.unpack-old']) {
      const staleDir = path.join(root, 'home/client', name);
      mkdirSync(staleDir, { recursive: true });
      utimesSync(staleDir, new Date(0), new Date(0));
    }
    const current = await ensureClient({ archivePath, cliVersion: '1.0.0', env });
    expect(listClients()).toEqual([path.basename(current)]);
  });

  it('leaves nothing behind when the archive is damaged or incomplete', async () => {
    writeFileSync(archivePath, 'not an archive');
    await expect(ensureClient({ archivePath, env })).rejects.toThrow(/Unable to unpack/);
    packArchive('other.js', '');
    await expect(ensureClient({ archivePath, env })).rejects.toThrow(/server\.js is missing/);
    expect(listClients()).toEqual([]);
  });

  it('says how to repair an installation without the preview app', async () => {
    await expect(ensureClient({ archivePath, env })).rejects.toThrow(/Reinstall it/);
  });

  it('uses --local-client as it is, and rejects a folder without server.js', async () => {
    writeFileSync(path.join(root, 'server.js'), '');
    expect(await ensureClient({ localClientPath: root, env })).toBe(root);
    await expect(ensureClient({ localClientPath: path.join(root, 'none'), env })).rejects.toThrow(/server\.js/);
  });
});

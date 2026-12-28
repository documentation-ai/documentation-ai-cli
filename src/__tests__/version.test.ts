import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { formatVersionOutput, runVersionCommand } from '../commands/version.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dai-version-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('version command', () => {
  it('prints CLI version and "not installed" when no cached client exists', () => {
    const daiHome = makeTempDir();
    const output = formatVersionOutput({
      env: { DAI_HOME: daiHome },
      cliVersion: '0.1.0',
    });
    expect(output).toBe('dai version 0.1.0\nclient version not installed');
  });

  it('prints CLI version and cached client version when installed', () => {
    const daiHome = makeTempDir();
    const currentDir = path.join(daiHome, 'client', 'current');
    mkdirSync(currentDir, { recursive: true });
    writeFileSync(path.join(currentDir, 'server.js'), '// ok\n', 'utf8');
    writeFileSync(path.join(currentDir, 'client-version.txt'), '2.4.1\n', 'utf8');

    const lines: string[] = [];
    const code = runVersionCommand({
      env: { DAI_HOME: daiHome },
      cliVersion: '0.1.0',
      log: (msg) => lines.push(msg),
    });

    expect(code).toBe(0);
    expect(lines).toEqual(['dai version 0.1.0\nclient version 2.4.1']);
  });
});

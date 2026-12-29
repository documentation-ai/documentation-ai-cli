import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { main } from '../cli.js';
import * as notifier from '../utils/notifier.js';

const tempDirs: string[] = [];

function makeCleanWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dai-cli-cmd-'));
  tempDirs.push(dir);

  writeFileSync(
    path.join(dir, 'documentation.json'),
    JSON.stringify(
      {
        name: 'Test Docs',
        initialRoute: 'intro',
        navigation: {
          tabs: [
            {
              tab: 'Docs',
              groups: [
                {
                  group: 'Start',
                  pages: [{ title: 'Intro', path: 'intro' }],
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  mkdirSync(path.join(dir, '.vale'), { recursive: true });
  writeFileSync(
    path.join(dir, 'intro.mdx'),
    '---\ntitle: Intro\n---\n\nWelcome to the documentation.\n',
    'utf8',
  );

  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('CLI wiring for validate, broken-links, and lint', () => {
  it('prints help listing validate, broken-links, and lint', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    for (const args of [['--help'], ['validate', '--help'], ['broken-links', '--help'], ['lint', '--help']]) {
      const code = await main(args);
      expect(code).toBe(0);
    }

    const output = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(output).toContain('validate [folder]');
    expect(output).toContain('broken-links [folder]');
    expect(output).toContain('lint [folder]');
    expect(output).toContain('--offline');
    expect(output).toContain('--check-external');
    expect(output).toContain('--skip-specs');
  });

  it('returns exit code 2 on unknown flags for validate, broken-links, and lint', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await main(['validate', '--unknown-flag'])).toBe(2);
    expect(await main(['broken-links', '--unknown-flag'])).toBe(2);
    expect(await main(['lint', '--unknown-flag'])).toBe(2);

    const output = errSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(output).toContain("Unknown option '--unknown-flag'.");
    expect(output).not.toContain('positional argument');
  });

  it('runs validate, broken-links, and lint with --json without calling update notifier', async () => {
    const dir = makeCleanWorkspace();
    const notifierSpy = vi.spyOn(notifier, 'findNewerVersion');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const validateCode = await main(['validate', dir, '--json']);
    const validateJson = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(validateCode).toBe(0);
    expect(validateJson.ok).toBe(true);

    const linksCode = await main(['broken-links', dir, '--json']);
    const linksJson = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(linksCode).toBe(0);
    expect(linksJson.summary.problems).toBe(0);

    const lintCode = await main(['lint', dir, '--offline', '--json']);
    const lintJson = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(lintCode).toBe(0);
    expect(lintJson.ok).toBe(true);

    expect(notifierSpy).not.toHaveBeenCalled();
  });

  it('accepts --json and repeated/comma-separated --files flags', async () => {
    const dir = makeCleanWorkspace();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(await main(['validate', dir, '--files', 'intro.mdx', '--skip-specs', '--json'])).toBe(0);
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).summary.filesChecked).toBeGreaterThan(0);

    expect(await main(['broken-links', dir, '--files', 'intro.mdx', '--skip-anchors', '--json'])).toBe(0);
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).summary.filesChecked).toBe(1);

    expect(await main(['lint', dir, '--files', 'intro.mdx', '--min-severity', 'warning', '--fail-on', 'warning', '--json'])).toBe(0);
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).summary.filesChecked).toBe(1);
  });

  it('rejects escaping --files path with exit code 2', async () => {
    const dir = makeCleanWorkspace();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await main(['validate', dir, '--files', '../etc/passwd'])).toBe(2);
    expect(await main(['broken-links', dir, '--files', '../etc/passwd'])).toBe(2);
    expect(await main(['lint', dir, '--files', '../etc/passwd'])).toBe(2);
  });
});

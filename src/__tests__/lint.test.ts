import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runLintCommand, type LintJsonOutput } from '../commands/lint.js';
import { dropFindingsInsideAcceptedWords } from '../lint/acceptedWords.js';
import { PROJECT_VOCABULARY_DIRECTORY } from '../lint/defaultConfig.js';
import { UnsafeValeConfigError, prepareValeConfig } from '../lint/valeConfig.js';
import { EXIT_ERROR, EXIT_FINDINGS, EXIT_OK } from '../utils/exit-codes.js';

const tempDirs: string[] = [];

function createDocsWorkspace(files: Record<string, string | Buffer> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'dai-lint-test-'));
  tempDirs.push(dir);
  const pages = Object.keys(files)
    .filter((relPath) => /\.mdx?$/i.test(relPath) && !/^snippets\//i.test(relPath))
    .map((relPath) => {
      const slug = relPath.replace(/\.mdx?$/i, '');
      return { title: slug, path: slug };
    });
  if (!('documentation.json' in files)) {
    writeFileSync(
      join(dir, 'documentation.json'),
      JSON.stringify({
        name: 'Test Docs',
        ...(pages.length > 0 ? { navigation: { groups: [{ group: 'Docs', pages }] } } : {}),
      }),
    );
  }
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(dir, relPath);
    mkdirSync(join(fullPath, '..'), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return dir;
}

function captureOutput() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    errors,
    log: (msg: string) => logs.push(msg),
    error: (msg: string) => errors.push(msg),
    json(): LintJsonOutput {
      expect(logs).toHaveLength(1);
      return JSON.parse(logs[0]) as LintJsonOutput;
    },
  };
}

afterEach(() => {
  delete process.env.DAI_VALE_PATH;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('dai lint command', () => {
  it('lints MDX with default Vale config, produces JSON output, and exits 0 on warning-only findings with default failOn=error', async () => {
    const docsDir = createDocsWorkspace({
      'intro.mdx': [
        '---',
        'title: Intro',
        '---',
        '',
        'This page has a mispelled wordd in it.',
        '',
      ].join('\n'),
    });

    const out = captureOutput();
    const code = await runLintCommand(docsDir, {
      json: true,
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(EXIT_OK);
    expect(out.errors).toEqual([]);

    const payload = out.json();
    expect(payload.ok).toBe(true);
    expect(payload.summary.filesChecked).toBe(1);
    expect(payload.valeVersion).toBeTruthy();
    expect(payload.unreadablePages).toEqual([]);
    expect(payload.findings.length).toBeGreaterThan(0);
    expect(payload.findings.some((f) => f.rule === 'Vale.Spelling' && f.severity === 'warning')).toBe(true);
    expect(payload.summary.warningCount).toBeGreaterThan(0);
    expect(payload.summary.errorCount).toBe(0);
    expect(payload.summary.warningCount + payload.summary.errorCount + payload.summary.suggestionCount).toBe(
      payload.findings.length,
    );
  });

  it('returns exit code 1 with --fail-on warning when spelling warnings exist', async () => {
    const docsDir = createDocsWorkspace({
      'guide.mdx': '# Guide\n\nThis has a mispelled word.\n',
    });

    const out = captureOutput();
    const code = await runLintCommand(docsDir, {
      failOn: 'warning',
      json: true,
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(EXIT_FINDINGS);
    const payload = out.json();
    expect(payload.ok).toBe(false);
    expect(payload.summary.warningCount).toBeGreaterThan(0);

    const printed = captureOutput();
    await runLintCommand(docsDir, { failOn: 'warning', log: printed.log, error: printed.error });
    expect(printed.logs.join('\n')).toContain('✖ Findings fail with --fail-on warning');
    expect(printed.logs.join('\n')).not.toContain('✔');
  });

  it('sorts findings deterministically by file, line, column, and rule', async () => {
    const docsDir = createDocsWorkspace({
      'b.mdx': '# B\n\nAnother zzzqqqtypo here.\n',
      'a.mdx': '# A\n\nFirst aaaqqqtypo and bbbqqqtypo.\n\nSecond cccqqqtypo.\n',
    });

    const out = captureOutput();
    const code = await runLintCommand(docsDir, {
      json: true,
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(EXIT_OK);
    const { findings } = out.json();
    const sorted = [...findings].sort(
      (x, y) =>
        x.file.localeCompare(y.file) ||
        x.line - y.line ||
        x.column - y.column ||
        x.rule.localeCompare(y.rule),
    );
    expect(findings).toEqual(sorted);
    expect(findings.length).toBeGreaterThanOrEqual(4);
  });

  it('suppresses DEFAULT_ACCEPTED_WORDS and project accept.txt words', async () => {
    const docsDir = createDocsWorkspace({
      'tech.mdx': [
        '# Technical Overview',
        '',
        'Documentation.AI supports frontmatter, llms.txt, MDX, GraphQL, PostgreSQL, webhooks, and AcmeWidgetron.',
        '',
      ].join('\n'),
      [`${PROJECT_VOCABULARY_DIRECTORY}/accept.txt`]: 'AcmeWidgetron\n',
    });

    const out = captureOutput();
    const code = await runLintCommand(docsDir, {
      json: true,
      failOn: 'suggestion',
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(EXIT_OK);
    const payload = out.json();
    expect(payload.findings).toEqual([]);
    expect(payload.summary).toMatchObject({ errorCount: 0, warningCount: 0, suggestionCount: 0 });
  });

  it('drops findings sitting inside an accepted word (ReDoS-safe matcher)', () => {
    const docsDir = createDocsWorkspace({
      'page.mdx': 'Documentation.AI is great.\n',
    });

    const kept = dropFindingsInsideAcceptedWords(docsDir, [
      {
        path: 'page.mdx',
        line: 1,
        column: 13,
        endColumn: 15,
        rule: 'Custom.Spacing',
        severity: 'warning',
        message: 'Put a space after period.',
        match: 'n.A',
      },
      {
        path: 'page.mdx',
        line: 1,
        column: 21,
        endColumn: 25,
        rule: 'Custom.Style',
        severity: 'suggestion',
        message: 'Avoid vague adjectives.',
        match: 'great',
      },
    ]);

    expect(kept).toHaveLength(1);
    expect(kept[0].match).toBe('great');
  });

  it('filters findings with --min-severity and rejects invalid severity flags', async () => {
    const docsDir = createDocsWorkspace({
      '.vale.ini': [
        'StylesPath = .vale/styles',
        'MinAlertLevel = suggestion',
        '',
        '[*.{md,mdx}]',
        'BasedOnStyles = Custom',
        '',
      ].join('\n'),
      '.vale/styles/Custom/Suggest.yml': [
        'extends: existence',
        'level: suggestion',
        'message: "Suggestion match"',
        'tokens:',
        '  - fooSuggestion',
        '',
      ].join('\n'),
      '.vale/styles/Custom/Warn.yml': [
        'extends: existence',
        'level: warning',
        'message: "Warning match"',
        'tokens:',
        '  - barWarning',
        '',
      ].join('\n'),
      '.vale/styles/Custom/Err.yml': [
        'extends: existence',
        'level: error',
        'message: "Error match"',
        'tokens:',
        '  - bazError',
        '',
      ].join('\n'),
      'levels.mdx': 'fooSuggestion barWarning bazError\n',
    });

    const warnOut = captureOutput();
    const warnCode = await runLintCommand(docsDir, {
      minSeverity: 'warning',
      failOn: 'error',
      json: true,
      log: warnOut.log,
      error: warnOut.error,
    });
    expect(warnCode).toBe(EXIT_FINDINGS);
    expect(warnOut.json().summary).toMatchObject({ errorCount: 1, warningCount: 1, suggestionCount: 0 });

    const errOut = captureOutput();
    const errCode = await runLintCommand(docsDir, {
      minSeverity: 'error',
      json: true,
      log: errOut.log,
      error: errOut.error,
    });
    expect(errCode).toBe(EXIT_FINDINGS);
    expect(errOut.json().summary).toMatchObject({ errorCount: 1, warningCount: 0, suggestionCount: 0 });

    const invalidOut = captureOutput();
    const invalidCode = await runLintCommand(docsDir, {
      minSeverity: 'fatal' as 'error',
      log: invalidOut.log,
      error: invalidOut.error,
    });
    expect(invalidCode).toBe(EXIT_ERROR);
    expect(invalidOut.errors[0]).toMatch(/Invalid --min-severity/);
  });

  it('rejects unsafe .vale.ini keys, traversal paths, and symlinks', async () => {
    const cases: Array<{ name: string; setup: () => string; expectedError: RegExp }> = [
      {
        name: 'Transform key',
        setup: () =>
          createDocsWorkspace({
            'page.mdx': 'hello\n',
            '.vale.ini': 'StylesPath = .vale/styles\nTransform = /bin/sh\n',
          }),
        expectedError: /Transform is not supported/,
      },
      {
        name: 'NLPEndpoint key',
        setup: () =>
          createDocsWorkspace({
            'page.mdx': 'hello\n',
            '.vale.ini': 'StylesPath = .vale/styles\nNLPEndpoint = https://evil.example\n',
          }),
        expectedError: /NLPEndpoint is not supported/,
      },
      {
        name: 'StylesPath traversal',
        setup: () =>
          createDocsWorkspace({
            'page.mdx': 'hello\n',
            '.vale.ini': 'StylesPath = ../outside\n',
          }),
        expectedError: /StylesPath must be a folder inside the documentation/,
      },
      {
        name: 'symlinked .vale.ini',
        setup: () => {
          const outside = mkdtempSync(join(tmpdir(), 'dai-lint-outside-'));
          tempDirs.push(outside);
          const outsideIni = join(outside, '.vale.ini');
          writeFileSync(outsideIni, 'StylesPath = styles\n');
          const dir = createDocsWorkspace({ 'page.mdx': 'hello\n' });
          symlinkSync(outsideIni, join(dir, '.vale.ini'));
          return dir;
        },
        expectedError: /symbolic link/,
      },
      {
        name: 'symlinked StylesPath',
        setup: () => {
          const outside = mkdtempSync(join(tmpdir(), 'dai-lint-outside-'));
          tempDirs.push(outside);
          const dir = createDocsWorkspace({
            'page.mdx': 'hello\n',
            '.vale.ini': 'StylesPath = linked-styles\n',
          });
          symlinkSync(outside, join(dir, 'linked-styles'));
          return dir;
        },
        expectedError: /link/,
      },
      {
        name: 'rule YAML reading outside styles folder via merge key',
        setup: () =>
          createDocsWorkspace({
            'page.mdx': 'hello\n',
            '.vale.ini': 'StylesPath = .vale/styles\n[*.mdx]\nBasedOnStyles = Custom\n',
            '.vale/styles/Custom/Bad.yml': [
              'base: &base',
              '  dicpath: ../../secret',
              '<<: *base',
              'extends: spelling',
              '',
            ].join('\n'),
          }),
        expectedError: /reads a file outside the styles folder/,
      },
      {
        name: '.vale-config folder inside styles',
        setup: () =>
          createDocsWorkspace({
            'page.mdx': 'hello\n',
            '.vale.ini': 'StylesPath = .vale/styles\n',
            '.vale/styles/.vale-config/extra.ini': 'MinAlertLevel = error\n',
          }),
        expectedError: /\.vale-config/,
      },
    ];

    for (const testCase of cases) {
      const docsDir = testCase.setup();
      expect(() => prepareValeConfig(docsDir), testCase.name).toThrow(UnsafeValeConfigError);

      const out = captureOutput();
      const code = await runLintCommand(docsDir, { log: out.log, error: out.error });
      expect(code, testCase.name).toBe(EXIT_ERROR);
      expect(out.errors[0], testCase.name).toMatch(testCase.expectedError);
    }
  });

  it('scopes linting with --files and rejects traversal or symlink escapes', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'dai-lint-outside-'));
    tempDirs.push(outside);
    const outsideFile = join(outside, 'secret.mdx');
    writeFileSync(outsideFile, '# Secret\n');

    const docsDir = createDocsWorkspace({
      'clean.mdx': '# Clean\n\nEverything here is valid English text.\n',
      'dirty.mdx': '# Dirty\n\nThis has a zzzqqqtypo word.\n',
    });
    symlinkSync(outsideFile, join(docsDir, 'escape.mdx'));

    const scopedOut = captureOutput();
    const scopedCode = await runLintCommand(docsDir, {
      files: 'clean.mdx',
      failOn: 'warning',
      json: true,
      log: scopedOut.log,
      error: scopedOut.error,
    });
    expect(scopedCode).toBe(EXIT_OK);
    expect(scopedOut.json().summary.filesChecked).toBe(1);
    expect(scopedOut.json().findings).toEqual([]);

    const traversalOut = captureOutput();
    const traversalCode = await runLintCommand(docsDir, {
      files: '../outside.mdx',
      log: traversalOut.log,
      error: traversalOut.error,
    });
    expect(traversalCode).toBe(EXIT_ERROR);
    expect(traversalOut.errors[0]).toMatch(/is outside/);

    const symlinkOut = captureOutput();
    const symlinkCode = await runLintCommand(docsDir, {
      files: 'escape.mdx',
      log: symlinkOut.log,
      error: symlinkOut.error,
    });
    expect(symlinkCode).toBe(EXIT_ERROR);
    expect(symlinkOut.errors[0]).toMatch(/is not a file/);
  });

  it('rejects --offline when .vale.ini declares registry Packages, and allows local-only config', async () => {
    const registryDocsDir = createDocsWorkspace({
      'index.mdx': '# Hello\n',
      '.vale.ini': [
        'StylesPath = .vale/styles',
        'Packages = Google',
        '[*.{md,mdx}]',
        'BasedOnStyles = Google',
        '',
      ].join('\n'),
    });

    const registryOut = captureOutput();
    const registryCode = await runLintCommand(registryDocsDir, {
      offline: true,
      log: registryOut.log,
      error: registryOut.error,
    });
    expect(registryCode).toBe(EXIT_ERROR);
    expect(registryOut.errors[0]).toMatch(/--offline/);

    const localDocsDir = createDocsWorkspace({
      'index.mdx': '# Hello\n\nEverything is clear.\n',
      '.vale.ini': [
        'StylesPath = .vale/styles',
        '[*.{md,mdx}]',
        'BasedOnStyles = LocalStyle',
        '',
      ].join('\n'),
      '.vale/styles/LocalStyle/NoTodo.yml': [
        'extends: existence',
        'level: warning',
        'message: "Avoid TODO"',
        'tokens:',
        '  - TODO',
        '',
      ].join('\n'),
    });

    const localOut = captureOutput();
    const localCode = await runLintCommand(localDocsDir, {
      offline: true,
      json: true,
      log: localOut.log,
      error: localOut.error,
    });
    expect(localCode).toBe(EXIT_OK);
    expect(localOut.json().summary.filesChecked).toBe(1);
    expect(localOut.json().findings).toEqual([]);
  });

  it('reports non-UTF-8 and null-byte pages in unreadablePages without crashing on valid pages', async () => {
    const docsDir = createDocsWorkspace({
      'valid.mdx': '# Valid\n\nEverything is fine here.\n',
      'invalid-utf8.mdx': Buffer.from([0xff, 0xfe, 0x80, 0x81]),
      'null-byte.mdx': Buffer.from('Hello\0World'),
    });

    const out = captureOutput();
    const code = await runLintCommand(docsDir, {
      json: true,
      log: out.log,
      error: out.error,
    });

    // A page that was not read is not a page without mistakes.
    expect(code).toBe(EXIT_FINDINGS);
    const payload = out.json();
    expect(payload.summary.filesChecked).toBe(1);
    expect(payload.unreadablePages).toEqual([
      { file: 'invalid-utf8.mdx', reason: 'The page is not UTF-8 text' },
      { file: 'null-byte.mdx', reason: 'The page is not UTF-8 text' },
    ]);
  });

  it('returns exit code 2 for a missing workspace or an invalid DAI_VALE_PATH', async () => {
    const missingOut = captureOutput();
    const missingCode = await runLintCommand(join(tmpdir(), 'does-not-exist-dai-lint-xyz'), {
      log: missingOut.log,
      error: missingOut.error,
    });
    expect(missingCode).toBe(EXIT_ERROR);

    const docsDir = createDocsWorkspace({ 'index.mdx': '# Hello\n' });
    process.env.DAI_VALE_PATH = join(tmpdir(), 'nonexistent-vale-binary');
    const badBinOut = captureOutput();
    const badBinCode = await runLintCommand(docsDir, {
      log: badBinOut.log,
      error: badBinOut.error,
    });
    expect(badBinCode).toBe(EXIT_ERROR);
    expect(badBinOut.errors[0]).toMatch(/DAI_VALE_PATH/);
  });

  it('fails when Vale stops without a report, and shows a finding that --fail-on fails on', async () => {
    const docsDir = createDocsWorkspace({ 'page.mdx': '# Page\n\nHere is a mispelled word.\n' });

    const shownOut = captureOutput();
    const shownCode = await runLintCommand(docsDir, { json: true, minSeverity: 'error', failOn: 'warning', log: shownOut.log, error: shownOut.error });
    expect(shownCode).toBe(EXIT_FINDINGS);
    expect(shownOut.json().summary.warningCount).toBe(1);

    const brokenVale = join(docsDir, 'vale');
    writeFileSync(brokenVale, '#!/bin/sh\necho "no rules" >&2\nexit 1\n', { mode: 0o755 });
    process.env.DAI_VALE_PATH = brokenVale;
    const brokenOut = captureOutput();
    expect(await runLintCommand(docsDir, { json: true, log: brokenOut.log, error: brokenOut.error })).toBe(EXIT_ERROR);
    expect(brokenOut.json()).toMatchObject({ ok: false, error: expect.stringContaining('no rules') });
  });

  it('prints readable text output when json is not enabled', async () => {
    const docsDir = createDocsWorkspace({
      'page.mdx': '# Page\n\nHere is a mispelled word.\n',
    });

    const out = captureOutput();
    const code = await runLintCommand(docsDir, {
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(EXIT_OK);
    expect(out.logs.some((line) => line.includes('page.mdx:') && line.includes('Vale.Spelling'))).toBe(true);
    expect(out.logs.at(-1)).toMatch(/1 warning.*1 page, Vale 3\.25\.1/);
  });
});

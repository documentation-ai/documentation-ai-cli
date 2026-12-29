// Ported from DocumentationAI-Backend/src/services/lint/lintPages.ts.
import { isUtf8 } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getErrorMessage } from '../utils/errors.js';
import { isMarkdownFile, readConfinedFile } from '../utils/workspace-files.js';
import { dropFindingsInsideAcceptedWords } from './acceptedWords.js';
import type { LintFinding, LintReport, UnreadablePage } from './lint.types.js';
import { prepareValeConfig } from './valeConfig.js';
import { downloadRegistryPackages, readValeVersion, runVale, type ValeAlert } from './runVale.js';

export interface LintPagesOptions {
  offline?: boolean;
}

function toFinding(path: string, alert: ValeAlert): LintFinding {
  return {
    path,
    line: alert.Line,
    column: alert.Span[0],
    endColumn: alert.Span[1],
    rule: alert.Check,
    severity: alert.Severity,
    message: alert.Message,
    match: alert.Match,
  };
}

function inReportOrder(first: LintFinding, second: LintFinding): number {
  return (
    first.path.localeCompare(second.path) ||
    first.line - second.line ||
    first.column - second.column ||
    first.rule.localeCompare(second.rule)
  );
}

/** The page's bytes, or why they can't be linted. Vale stops on a page that is not UTF-8, or passes over it as if it were clean. */
function readPage(documentationDirectory: string, pagePath: string): Buffer | string {
  try {
    const contents = readConfinedFile(documentationDirectory, pagePath);
    if (!contents) return 'The page is not a file in the documentation';
    return isUtf8(contents) && !contents.includes(0) ? contents : 'The page is not UTF-8 text';
  } catch (error) {
    return getErrorMessage(error);
  }
}

/** Copies the pages to where Vale lints them, each at its own path, and returns those it could not. */
function copyPages(documentationDirectory: string, pagesDirectory: string, pagePaths: string[]): UnreadablePage[] {
  const unreadablePages: UnreadablePage[] = [];
  for (const pagePath of pagePaths) {
    const contents = readPage(documentationDirectory, pagePath);
    if (typeof contents === 'string') {
      unreadablePages.push({ path: pagePath, reason: contents });
      continue;
    }
    mkdirSync(dirname(join(pagesDirectory, pagePath)), { recursive: true });
    writeFileSync(join(pagesDirectory, pagePath), contents);
  }
  return unreadablePages;
}

/**
 * Lints pages of a documentation, given as paths relative to its root, with
 * the documentation's own configuration or the default one.
 *
 * Throws UnsafeValeConfigError when the documentation's configuration is not
 * allowed, ValeConfigError when Vale refuses it, offline mode prevents package
 * downloads, or Vale cannot download a package it names, and ValeRunError when
 * Vale could not run at all.
 */
export async function lintPages(
  documentationDirectory: string,
  pagePaths: string[],
  options: LintPagesOptions = {},
): Promise<LintReport> {
  const lintablePagePaths = pagePaths.filter(isMarkdownFile);
  const config = prepareValeConfig(documentationDirectory);
  try {
    if (lintablePagePaths.length === 0) {
      return { findings: [], unreadablePages: [], pagesLinted: 0, valeVersion: readValeVersion() };
    }

    await downloadRegistryPackages(config, { offline: options.offline });
    const pagesLeftOut = copyPages(documentationDirectory, config.pagesDirectory, lintablePagePaths);
    const copiedPagePaths = lintablePagePaths.filter((pagePath) => !pagesLeftOut.some((page) => page.path === pagePath));
    const { alertsByPath, unreadablePages: pagesValeCouldNotRead } = await runVale(config, copiedPagePaths);
    const unreadablePages = [...pagesLeftOut, ...pagesValeCouldNotRead];
    const valeFindings = Object.entries(alertsByPath).flatMap(([path, alerts]) =>
      alerts.map((alert) => toFinding(path, alert)),
    );
    const findings = dropFindingsInsideAcceptedWords(documentationDirectory, valeFindings).sort(inReportOrder);
    return {
      findings,
      unreadablePages,
      pagesLinted: lintablePagePaths.length - unreadablePages.length,
      valeVersion: readValeVersion(),
    };
  } finally {
    config.dispose();
  }
}

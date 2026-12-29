import { resolvePublishedWorkspaceFiles } from '../helpers/published-files.js';
import type { LintFinding, LintSeverity, UnreadablePage } from '../lint/lint.types.js';
import { lintPages } from '../lint/lintPages.js';
import { PLATFORM_VALE_VERSION } from '../lint/runVale.js';
import {
  parseSiteConfig,
  runCheckCommand,
  type CheckCommandOptions,
  type CheckContext,
  type CheckOutcome,
} from '../utils/check-command.js';
import { appendTo } from '../utils/collections.js';
import { formatCount, formatLocation, type ReportGroup } from '../utils/report.js';
import type { Tone } from '../utils/terminal.js';

export interface LintCommandOptions extends CheckCommandOptions {
  minSeverity?: string;
  failOn?: string;
  offline?: boolean;
}

export interface LintJsonOutput {
  ok: boolean;
  directory: string;
  valeVersion: string;
  findings: Array<Omit<LintFinding, 'path'> & { file: string }>;
  unreadablePages: Array<{ file: string; reason: string }>;
  summary: { filesChecked: number; errorCount: number; warningCount: number; suggestionCount: number };
}

const SEVERITIES: LintSeverity[] = ['suggestion', 'warning', 'error'];
const SEVERITY_TONES: Record<LintSeverity, Tone> = { suggestion: 'info', warning: 'warning', error: 'error' };

function readSeverityRank(value: string | undefined, fallback: LintSeverity, flag: string): number {
  const rank = SEVERITIES.indexOf((value ?? fallback) as LintSeverity);
  if (rank === -1) throw new Error(`Invalid ${flag} "${value}". Use suggestion, warning or error.`);
  return rank;
}

const getSeverityRank = ({ severity }: LintFinding): number => SEVERITIES.indexOf(severity);

function toReportGroups(findings: LintFinding[], unreadablePages: UnreadablePage[]): ReportGroup[] {
  const findingsByPage = new Map<string, LintFinding[]>();
  for (const finding of findings) appendTo(findingsByPage, finding.path, [finding]);
  return [
    ...unreadablePages.map(({ path, reason }): ReportGroup => ({ tone: 'error', title: `${path} could not be read`, detail: reason, places: [] })),
    ...[...findingsByPage].map(([path, pageFindings]): ReportGroup => ({
      tone: SEVERITY_TONES[SEVERITIES[Math.max(...pageFindings.map(getSeverityRank))]],
      title: path,
      note: formatCount(pageFindings.length, 'finding'),
      places: pageFindings.map(({ line, column, message, rule, severity }) => ({
        location: formatLocation(path, line, column),
        text: message,
        note: rule,
        tone: SEVERITY_TONES[severity],
      })),
    })),
  ];
}

function getSuccessTitle(findingCount: number, pageCount: number): string {
  if (pageCount === 0) return 'No pages to check';
  return findingCount > 0 ? 'No errors' : 'Your writing looks good';
}

async function checkWriting({ docsDir, configText, selectedFiles }: CheckContext, options: LintCommandOptions): Promise<CheckOutcome> {
  const failOnRank = readSeverityRank(options.failOn, 'error', '--fail-on');
  // A finding that fails the check is always shown.
  const shownRank = Math.min(readSeverityRank(options.minSeverity, 'suggestion', '--min-severity'), failOnRank);

  const pagePaths = selectedFiles
    ? [...selectedFiles].sort()
    : resolvePublishedWorkspaceFiles(docsDir, parseSiteConfig(configText)).allFiles;
  const report = await lintPages(docsDir, pagePaths, { offline: options.offline });
  const findings = report.findings.filter((finding) => getSeverityRank(finding) >= shownRank);
  const countFindings = (severity: LintSeverity) => findings.filter((finding) => finding.severity === severity).length;
  const summary: LintJsonOutput['summary'] = {
    filesChecked: report.pagesLinted,
    errorCount: countFindings('error'),
    warningCount: countFindings('warning'),
    suggestionCount: countFindings('suggestion'),
  };

  const isPassed = report.unreadablePages.length === 0 && !findings.some((finding) => getSeverityRank(finding) >= failOnRank);
  const payload: LintJsonOutput = {
    ok: isPassed,
    directory: docsDir,
    valeVersion: report.valeVersion,
    findings: findings.map(({ path, ...finding }) => ({ file: path, ...finding })),
    unreadablePages: report.unreadablePages.map(({ path, reason }) => ({ file: path, reason })),
    summary,
  };
  const versionNote =
    report.valeVersion === PLATFORM_VALE_VERSION ? '' : ` (Documentation.AI uses ${PLATFORM_VALE_VERSION}, so results can differ)`;
  return {
    isPassed,
    payload,
    groups: toReportGroups(findings, report.unreadablePages),
    counts: [
      { tone: 'error', count: summary.errorCount, label: 'error' },
      { tone: 'error', count: report.unreadablePages.length, label: 'unreadable page' },
      { tone: 'warning', count: summary.warningCount, label: 'warning' },
      { tone: 'info', count: summary.suggestionCount, label: 'suggestion' },
    ],
    successTitle: getSuccessTitle(findings.length, report.pagesLinted),
    strictFailureTitle: `Findings fail with --fail-on ${options.failOn}`,
    scope: `${formatCount(report.pagesLinted, 'page')}, Vale ${report.valeVersion}${versionNote}`,
  };
}

/** Checks spelling and style with Vale, as the platform does. */
export const runLintCommand = (directory: string | undefined, options: LintCommandOptions = {}): Promise<number> =>
  runCheckCommand(directory, options, 'Reading your pages', (context) => checkWriting(context, options));

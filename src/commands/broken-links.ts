import { aggregate, summarize, type FindingGroup, type ScanSummary } from '../broken-links/aggregate.js';
import { buildAnchorSet } from '../broken-links/anchors.js';
import { buildLookup } from '../broken-links/buildLookup.js';
import { checkUrls, externalFindings, type RoutableCheckFn } from '../broken-links/externalCheck.js';
import { extractConfigLinks } from '../broken-links/extractConfigLinks.js';
import { extractLinks } from '../broken-links/extractLinks.js';
import { findLinksTo, type LinksOnPage } from '../broken-links/findLinksTo.js';
import type { ExtractedLink, Finding, FindingReason, LinkLookup } from '../broken-links/linkCheck.types.js';
import { resolveAnchors, resolveLinks, resolveLocalAssets, type PendingAnchor } from '../broken-links/resolveLinks.js';
import { generateApiPages } from '../helpers/api-pages.js';
import { mdxConfigOf } from '../helpers/mdx-config.js';
import { listNavigationPages } from '../helpers/navigation-pages.js';
import { resolvePublishedWorkspaceFiles } from '../helpers/published-files.js';
import {
  parseSiteConfig,
  runCheckCommand,
  type CheckCommandOptions,
  type CheckContext,
  type CheckOutcome,
} from '../utils/check-command.js';
import { mergeInto } from '../utils/collections.js';
import { getErrorMessage } from '../utils/errors.js';
import { formatCount, formatLocation, type ReportGroup, type ReportPlace } from '../utils/report.js';
import { CONFIG_FILE, isMarkdownFile, readConfinedText } from '../utils/workspace-files.js';
import { toNavPath } from '../validate/navigation.visitor.js';

export interface BrokenLinksCommandOptions extends CheckCommandOptions {
  checkExternal?: boolean;
  skipAnchors?: boolean;
  linksTo?: string;
  strict?: boolean;
  fetchImpl?: typeof fetch;
  /** Replaces the check that a web address is public, for tests without DNS. */
  routableCheck?: RoutableCheckFn;
}

/** Where a link is, in the `--json` output. */
interface LinkPlace {
  file: string;
  line: number;
  column: number;
  raw: string;
}

export interface BrokenLinksReport {
  ok: boolean;
  directory: string;
  summary: ScanSummary & { filesChecked: number; externalChecked: number; externalSkipped: number };
  groups: Array<Omit<FindingGroup, 'sources'> & { places: LinkPlace[] }>;
}

interface ScannedFile extends LinksOnPage {
  file: string;
}

interface SiteScan {
  lookup: LinkLookup;
  /** The files whose links are checked. */
  files: ScannedFile[];
  configLinks: ExtractedLink[];
  /** The headings of every page whose headings are all known. */
  anchorsByPage: Map<string, Set<string>>;
  /** Navigation pages without a file, and pages that could not be read. */
  pageFindings: Finding[];
}

const MAX_LISTED_PLACES = 10;

/** The heading of each kind of problem. */
const describeProblem: Record<FindingReason, (target: string) => string> = {
  page_not_found: (target) => `/${target} is not a page`,
  page_file_missing: (target) => `/${target} is in the navigation, but has no file`,
  page_not_read: (target) => `${target} could not be read, so its links were not checked`,
  api_page_not_checked: (target) => `/${target} was not checked, because its API spec could not be read`,
  asset_not_found: (target) => `${target} does not exist`,
  redirect_target_missing: (target) => `/${target} redirects to a missing page`,
  redirect_loop: (target) => `/${target} redirects in a circle`,
  anchor_not_found: (target) => `/${target} is not a heading on that page`,
  external_not_found: (target) => `${target} does not exist`,
  external_unverified: (target) => `${target} could not be checked`,
  external_not_checked: (target) => `${target} was not checked`,
};

const toFileFinding = (file: string, raw: string, reason: FindingReason, targetKey: string, detail?: string): Finding => ({
  link: { raw, kind: 'nav-path', source: file, line: 0, column: 0 },
  targetKey,
  reason,
  detail,
});

async function scanSite({ docsDir, configText, selectedFiles }: CheckContext): Promise<SiteScan> {
  const config = parseSiteConfig(configText);
  const apiPages = await generateApiPages(docsDir, config);
  const lookup = buildLookup(config, listNavigationPages(config), apiPages);
  const { pageFiles, missingPages, snippetFiles } = resolvePublishedWorkspaceFiles(docsDir, config);
  const isSelected = (file: string) => selectedFiles === null || selectedFiles.has(file);

  // Files the site does not publish are read only when they are asked for.
  const pagePathByFile = new Map(pageFiles.map(({ relPath, pagePath }) => [relPath, pagePath]));
  for (const file of selectedFiles ?? []) {
    if (isMarkdownFile(file) && !pagePathByFile.has(file)) pagePathByFile.set(file, toNavPath(file));
  }
  const snippets = new Set(snippetFiles);
  for (const file of snippetFiles) pagePathByFile.set(file, '');

  const mdxConfig = mdxConfigOf(config);
  const isConfigSelected = isSelected(CONFIG_FILE);
  const scan: SiteScan = {
    lookup,
    files: [],
    configLinks: isConfigSelected ? extractConfigLinks(config) : [],
    anchorsByPage: new Map(),
    pageFindings: isConfigSelected
      ? missingPages
          .filter(({ pagePath }) => !apiPages.paths.has(pagePath) && !lookup.isMaybeApiPage(pagePath))
          .map(({ pagePath }) => toFileFinding(CONFIG_FILE, `/${pagePath}`, 'page_file_missing', pagePath))
      : [],
  };

  for (const [file, pagePath] of [...pagePathByFile].sort(([first], [second]) => first.localeCompare(second))) {
    try {
      const { links, hasSnippets, ...anchorSources } = extractLinks(readConfinedText(docsDir, file) ?? '', file, mdxConfig);
      const isSnippet = snippets.has(file);
      if (!isSnippet && !hasSnippets) scan.anchorsByPage.set(pagePath, buildAnchorSet(anchorSources));
      // A relative link or an anchor in a snippet depends on the page that imports it.
      const checkedLinks = isSnippet ? links.filter(({ raw }) => /^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(raw.trim())) : links;
      if (isSelected(file)) scan.files.push({ file, pagePath, links: checkedLinks });
    } catch (error) {
      if (isSelected(file)) scan.pageFindings.push(toFileFinding(file, file, 'page_not_read', file, getErrorMessage(error)));
    }
  }
  return scan;
}

const toLinkPlace = ({ source, line, column, raw }: Pick<ExtractedLink, 'source' | 'line' | 'column' | 'raw'>): LinkPlace => ({ file: source, line, column, raw });

const toReportPlace = ({ source, line, column, raw }: Pick<ExtractedLink, 'source' | 'line' | 'column' | 'raw'>): ReportPlace => ({
  location: formatLocation(source, line, column),
  text: raw,
});

/** One group for each broken target. Links that could not be checked for the same reason are one group. */
function toReportGroups(groups: FindingGroup[]): ReportGroup[] {
  const reportGroups = new Map<string, ReportGroup>();
  for (const { reason, targetKey, status, httpStatus, detail, sources } of groups) {
    const isBroken = status === 'broken';
    const places = sources.map(toReportPlace);
    const key = isBroken ? `${reason} ${targetKey}` : `${reason} ${detail}`;
    const sameGroup = reportGroups.get(key);
    if (sameGroup) {
      sameGroup.places.push(...places);
      sameGroup.title = `${reason === 'api_page_not_checked' ? 'Some API pages' : 'Some links'} could not be checked`;
      continue;
    }
    reportGroups.set(key, {
      tone: isBroken ? 'error' : 'warning',
      title: describeProblem[reason](targetKey),
      note: httpStatus ? `HTTP ${httpStatus}` : undefined,
      detail,
      places,
    });
  }
  return [...reportGroups.values()].map((group) => ({
    ...group,
    places: group.places.slice(0, MAX_LISTED_PLACES),
    hiddenPlaceCount: Math.max(0, group.places.length - MAX_LISTED_PLACES),
  }));
}

function listLinksTo(target: string, directory: string, { lookup, files, configLinks }: SiteScan): CheckOutcome {
  const matches = findLinksTo(target, [...files, { pagePath: '', links: configLinks }], lookup);
  const places = matches.map(toReportPlace);
  const title = matches.length === 0 ? `Nothing links to ${target}` : `${formatCount(matches.length, 'link')} to ${target}`;
  return {
    isPassed: true,
    payload: { ok: true, directory, target, count: matches.length, places: matches.map(toLinkPlace) },
    groups: matches.length > 0 ? [{ tone: 'info', title, places }] : [],
    counts: [],
    successTitle: title,
    scope: formatCount(files.length, 'file'),
  };
}

async function checkLinks(context: CheckContext, options: BrokenLinksCommandOptions): Promise<CheckOutcome> {
  const linksTo = options.linksTo?.trim();
  if (linksTo === '') throw new Error('--links-to needs a page, such as /guides/setup or /guides/setup#install.');

  const scan = await scanSite(context);
  if (linksTo) return listLinksTo(linksTo, context.docsDir, scan);

  const findings: Finding[] = [...scan.pageFindings];
  const pendingAnchors: PendingAnchor[] = [];
  const externalUrls = new Map<string, ExtractedLink[]>();
  for (const { file, pagePath, links } of [...scan.files, { file: CONFIG_FILE, pagePath: '', links: scan.configLinks }]) {
    const resolved = resolveLinks(links, pagePath, scan.lookup);
    findings.push(...resolved.findings, ...resolveLocalAssets(links, file, context.docsDir));
    pendingAnchors.push(...resolved.pendingAnchors);
    mergeInto(externalUrls, resolved.externalUrls);
  }
  if (!options.skipAnchors) findings.push(...resolveAnchors(pendingAnchors, scan.anchorsByPage));

  let externalChecked = 0;
  if (options.checkExternal) {
    const checked = await checkUrls(externalUrls.keys(), { fetch: options.fetchImpl, routableCheck: options.routableCheck });
    findings.push(...externalFindings(externalUrls, checked));
    externalChecked = checked.results.size;
  }

  const groups = aggregate(findings);
  const summary: BrokenLinksReport['summary'] = {
    ...summarize(groups),
    filesChecked: scan.files.length + (context.selectedFiles === null || context.selectedFiles.has(CONFIG_FILE) ? 1 : 0),
    externalChecked,
    externalSkipped: externalUrls.size - externalChecked,
  };
  const { broken, unverified, not_checked: notChecked } = summary.byStatus;
  const isPassed = broken === 0 && !(options.strict && unverified > 0);
  const report: BrokenLinksReport = {
    ok: isPassed,
    directory: context.docsDir,
    summary,
    groups: groups.map(({ sources, ...group }) => ({ ...group, places: sources.map(toLinkPlace) })),
  };
  const skippedNote = options.checkExternal || externalUrls.size === 0
    ? []
    : [`${formatCount(externalUrls.size, 'web link')} skipped (add --check-external)`];
  return {
    isPassed,
    payload: report,
    groups: toReportGroups(groups),
    counts: [
      { tone: 'error', count: broken, label: 'broken link' },
      { tone: 'warning', count: unverified + notChecked, label: 'unchecked link' },
    ],
    successTitle: 'No broken links',
    strictFailureTitle: 'Unchecked links fail with --strict',
    scope: [formatCount(summary.filesChecked, 'file'), ...skippedNote].join(', '),
  };
}

/** Finds links, anchors and images that lead nowhere. */
export const runBrokenLinksCommand = (
  directory: string | undefined,
  options: BrokenLinksCommandOptions = {},
): Promise<number> =>
  runCheckCommand(directory, options, 'Following your links', (context) => checkLinks(context, options));

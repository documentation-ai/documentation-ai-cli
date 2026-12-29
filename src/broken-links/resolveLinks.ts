// Ported from DocumentationAI-Backend/src/services/link-check/resolveLinks.ts.
/**
 * Decides which links are broken: pages and redirects at once, headings after every page has been read.
 */

import path from 'node:path';

import { leavesWorkspace, statConfinedFile } from '../utils/workspace-files.js';
import { normalizePath } from '../helpers/navigation-pages.js';
import { classifyLink, splitTarget } from './classifyLink.js';
import { appendTo } from '../utils/collections.js';
import { IMAGE_LINK_KINDS } from './linkCheck.types.js';
import type { ExtractedLink, Finding, LinkLookup } from './linkCheck.types.js';
import { decodeAddress, followRedirects, toPagePath } from './redirects.js';

/** An anchor whose page exists, to be checked once that page's headings are known. */
export interface PendingAnchor {
  link: ExtractedLink;
  targetPath: string;
  anchor: string;
}

export interface ResolveResult {
  findings: Finding[];
  pendingAnchors: PendingAnchor[];
  externalUrls: Map<string, ExtractedLink[]>;
}

/** A URL with a scheme, a `/path` or an `#anchor`. */
const COMPLETE_URL = /^([a-z][a-z0-9+-]*:|[/#])/i;
const EXTERNAL_ASSET = /^(?:[a-z][a-z0-9+.-]+:|\/\/|#)/i;
/** A path from the root of the host, unlike `//host`. */
const ROOT_PATH = /^\/(?!\/)/;

/** Scrolls to the top of any page, as browsers define it. */
const TOP_ANCHOR = 'top';

/**
 * The address a link opens, as `classifyLink` reads it. The site adds https:// to a social link written as a bare
 * domain (`x.com/acme`), and leaves a raw `<a>` as written, which is what `!/path` means on any other link.
 */
export function toAddress({ raw, kind, component }: ExtractedLink): string {
  const address = raw.trim();
  if (kind === 'social-link' && !COMPLETE_URL.test(address)) return `https://${address}`;
  return component === 'a' && ROOT_PATH.test(address) ? `!${address}` : address;
}

/** Resolves the links of one page, or of documentation.json. Images are left to `resolveLocalAssets`. */
export function resolveLinks(
  links: readonly ExtractedLink[],
  sourcePagePath: string,
  lookup: LinkLookup,
): ResolveResult {
  const sourcePage = normalizePath(sourcePagePath);
  const findings: Finding[] = [];
  const pendingAnchors: PendingAnchor[] = [];
  const externalUrls = new Map<string, ExtractedLink[]>();

  for (const link of links) {
    if (IMAGE_LINK_KINDS.has(link.kind)) continue;
    const target = classifyLink(toAddress(link), sourcePage, lookup);

    if (target.type === 'external') appendTo(externalUrls, target.url, [link]);
    if (target.type === 'anchor-only') pendingAnchors.push({ link, targetPath: sourcePage, anchor: target.anchor });
    if (target.type !== 'internal') continue;

    const targetPath = toPagePath(target.path, lookup);
    const outcome = followRedirects(targetPath, lookup);
    if (outcome.type === 'resolved') {
      const anchor = outcome.anchor ?? target.anchor;
      if (outcome.path !== null && anchor) pendingAnchors.push({ link, targetPath: outcome.path, anchor });
    } else if (outcome.type === 'loop') {
      findings.push({ link, targetKey: outcome.path, reason: 'redirect_loop', detail: outcome.cycle.map((page) => `/${page}`).join(' → ') });
    } else if (lookup.isMaybeApiPage(outcome.type === 'dead-end' ? outcome.path : targetPath)) {
      findings.push({ link, targetKey: targetPath, reason: 'api_page_not_checked' });
    } else if (outcome.type === 'dead-end') {
      findings.push({ link, targetKey: targetPath, reason: 'redirect_target_missing', detail: `It redirects to /${outcome.path}, which is not a page.` });
    } else {
      findings.push({ link, targetKey: targetPath, reason: 'page_not_found' });
    }
  }

  return { findings, pendingAnchors, externalUrls };
}

/** Finds images and other media of the repository that do not exist. A relative path may start at the page or at the root. */
export function resolveLocalAssets(links: readonly ExtractedLink[], sourceFile: string, docsDir: string): Finding[] {
  const sourceDir = path.posix.dirname(sourceFile);
  return links.flatMap((link): Finding[] => {
    const raw = link.raw.trim();
    if (!IMAGE_LINK_KINDS.has(link.kind) || !raw || EXTERNAL_ASSET.test(raw)) return [];

    const assetPath = decodeAddress(splitTarget(raw).path);
    const fromRoot = path.posix.normalize(assetPath.replace(/^\/+/, ''));
    const candidates = assetPath.startsWith('/') ? [fromRoot] : [path.posix.join(sourceDir, assetPath), fromRoot];
    const exists = candidates.some((file) => !leavesWorkspace(file) && statConfinedFile(docsDir, file)?.isFile());
    return exists ? [] : [{ link, targetKey: candidates[0], reason: 'asset_not_found' }];
  });
}

/** Checks anchors against the headings of every page that was read. An anchor on any other page is left alone. */
export function resolveAnchors(
  pending: readonly PendingAnchor[],
  anchorsByPage: ReadonlyMap<string, ReadonlySet<string>>,
): Finding[] {
  return pending.flatMap(({ link, targetPath, anchor }): Finding[] => {
    const anchors = anchorsByPage.get(targetPath);
    const isKnown = !anchors || anchor === TOP_ANCHOR || anchors.has(anchor) || anchors.has(decodeAddress(anchor));
    return isKnown ? [] : [{ link, targetKey: `${targetPath}#${anchor}`, reason: 'anchor_not_found' }];
  });
}

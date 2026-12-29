/**
 * Follows the redirects of documentation.json as the site does. The matching up to `sortRedirectsByProcessingOrder`
 * is a copy of DocumentationAI-App/src/lib/redirects.ts, which is what answers a visitor; change both together.
 */

import { isWebAddress } from '../utils/workspace-files.js';
import type { LinkLookup, Redirect } from './linkCheck.types.js';
import { normalizePath } from '../helpers/navigation-pages.js';

/** One address segment as written, undoing percent-encoding; a malformed escape is kept as it came. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The only wildcard character. A source holds at most one; Mintlify skips a source with more. */
const WILDCARD = '*';

/** The key a partial wildcard's matched text is kept under, as `*` is never a parameter name. */
const PARTIAL_WILDCARD_CAPTURE = WILDCARD;

/** A parameter, `:slug`: exactly one segment. */
const isParameterSegment = (segment: string) => segment.startsWith(':') && !segment.includes(WILDCARD);

/** A wildcard, `:slug*`: any number of segments, none included. */
const isWildcardSegment = (segment: string) => /^:[^*]+\*$/.test(segment);

/** A partial wildcard, `concepts-*`: any text where the `*` is, inside one segment. */
const isPartialWildcardSegment = (segment: string) =>
  !segment.startsWith(':') && segment.includes(WILDCARD);

const hasMoreThanOneWildcard = (source: string) => source.indexOf(WILDCARD) !== source.lastIndexOf(WILDCARD);

/**
 * The text a partial wildcard matches in one path segment, or null. Both sides
 * are compared decoded, as plain segments are; the matched text goes back into
 * a URL, so it is encoded again when the request sent it encoded.
 */
const matchPartialWildcard = (sourceSegment: string, pathSegment: string): string | null => {
  const [textBefore, textAfter] = sourceSegment.split(WILDCARD).map(decodeSegment);
  const segment = decodeSegment(pathSegment);
  const isPartialWildcardMatch =
    segment.length >= textBefore.length + textAfter.length &&
    segment.startsWith(textBefore) &&
    segment.endsWith(textAfter);
  if (!isPartialWildcardMatch) return null;

  const matchedText = segment.slice(textBefore.length, segment.length - textAfter.length);
  return segment === pathSegment ? matchedText : encodeURIComponent(matchedText);
};

/**
 * Matches a pathname against a redirect source pattern.
 *
 * - `:slug` (a parameter) matches one segment.
 * - `:slug*` (a wildcard) matches any number of segments, none included, so
 *   `/beta/:slug*` matches `/beta`, `/beta/intro` and `/beta/api/users`.
 * - `concepts-*` (a partial wildcard) matches one segment that starts with
 *   `concepts-`; its text is kept under `*`.
 *
 * A request path arrives percent-encoded (`/pori%C5%A1i%C5%A5`) while a source
 * is usually saved as plain text (`/porišiť`), so both are compared decoded.
 *
 * @param pathname - The incoming request pathname
 * @param source - The redirect source pattern
 * @returns Object with matched parameters or null if no match
 */
function matchRedirectPath(pathname: string, source: string): Record<string, string> | null {
  // Normalize paths by removing trailing slashes (except root)
  const normalizedPathname = pathname === '/' ? '/' : pathname.replace(/\/$/, '');
  const normalizedSource = source === '/' ? '/' : source.replace(/\/$/, '');

  if (hasMoreThanOneWildcard(normalizedSource)) return null;

  // Split paths into segments
  const pathSegments = normalizedPathname.split('/').filter(Boolean);
  const sourceSegments = normalizedSource.split('/').filter(Boolean);

  // The one wildcard takes whatever the segments around it leave.
  const wildcardIndex = normalizedSource.includes(WILDCARD) ? sourceSegments.findIndex(isWildcardSegment) : -1;
  const hasWildcard = wildcardIndex !== -1;
  const segmentsBefore = hasWildcard ? sourceSegments.slice(0, wildcardIndex) : sourceSegments;
  const segmentsAfter = hasWildcard ? sourceSegments.slice(wildcardIndex + 1) : [];
  const fixedSegmentCount = segmentsBefore.length + segmentsAfter.length;
  const hasMatchingSegmentCount = hasWildcard
    ? pathSegments.length >= fixedSegmentCount
    : pathSegments.length === fixedSegmentCount;
  if (!hasMatchingSegmentCount) return null;

  const segmentsAfterStart = pathSegments.length - segmentsAfter.length;
  const segmentPairs: Array<[string, string]> = [
    ...segmentsBefore.map((segment, i): [string, string] => [segment, pathSegments[i]]),
    ...segmentsAfter.map((segment, i): [string, string] => [segment, pathSegments[segmentsAfterStart + i]]),
  ];

  const params: Record<string, string> = {};

  for (const [sourceSegment, pathSegment] of segmentPairs) {
    if (isParameterSegment(sourceSegment)) {
      params[sourceSegment.slice(1)] = pathSegment;
    } else if (isPartialWildcardSegment(sourceSegment)) {
      const matchedText = matchPartialWildcard(sourceSegment, pathSegment);
      if (matchedText === null) return null;
      params[PARTIAL_WILDCARD_CAPTURE] = matchedText;
    }
    // Exact match required (case-sensitive)
    else if (decodeSegment(sourceSegment) !== decodeSegment(pathSegment)) {
      return null;
    }
  }

  if (hasWildcard) {
    const wildcardName = sourceSegments[wildcardIndex].slice(1, -WILDCARD.length);
    params[wildcardName] = pathSegments.slice(segmentsBefore.length, segmentsAfterStart).join('/');
  }

  return params;
}

const escapeForRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Applies matched parameters to a destination pattern.
 *
 * Every `:name` and `:name*` the source matched is replaced, and a `*` takes a
 * partial wildcard's text. A name is only replaced as a whole, so `:slugs`
 * stays when only `slug` matched. A wildcard that matched no segments takes
 * the slash before it along, so `/v2/:slug*` gives `/v2`, not `/v2/`.
 *
 * @param destination - The redirect destination pattern
 * @param params - Matched parameters from the source
 * @returns The final destination path with parameters substituted
 */
function applyRedirectDestination(
  destination: string,
  params: Record<string, string>
): string {
  const parameterNames = Object.keys(params)
    .filter((name) => name !== PARTIAL_WILDCARD_CAPTURE)
    .sort((a, b) => b.length - a.length)
    .map(escapeForRegExp);
  const hasPartialWildcard = PARTIAL_WILDCARD_CAPTURE in params;
  if (!parameterNames.length && !hasPartialWildcard) return destination;

  // One pass, so a filled-in value is never read as a token. The name group
  // must always exist, or `replace` hands over the match offset in its place;
  // `(?!)` never matches and stands in when only a partial wildcard matched.
  const namePattern = parameterNames.join('|') || '(?!)';
  const destinationTokenPattern = new RegExp(`(/?)(?::(${namePattern})\\*?(?!\\w)|\\*)`, 'g');
  const filledDestination = destination.replace(
    destinationTokenPattern,
    (token, slash: string, name: string | undefined) => {
      if (name === undefined && !hasPartialWildcard) return token;
      const value = params[name ?? PARTIAL_WILDCARD_CAPTURE];
      return value ? `${slash}${value}` : '';
    },
  );

  return destination.startsWith('/') && !filledDestination.startsWith('/') ? `/${filledDestination}` : filledDestination;
}

type RedirectSourceKind = 'exact' | 'partialWildcard' | 'parameterOrWildcard';

const getRedirectSourceKind = (source: string): RedirectSourceKind => {
  if (!/[:*]/.test(source)) return 'exact';
  const segments = source.split('/');
  if (segments.some(isPartialWildcardSegment)) return 'partialWildcard';
  if (segments.some((segment) => isParameterSegment(segment) || isWildcardSegment(segment))) return 'parameterOrWildcard';
  return 'exact';
};

/**
 * The redirects in the order they are tried, as Mintlify tries them: exact
 * sources, then partial wildcards, then parameters and wildcards. Within each
 * group the list's own order holds, so a specific rule placed first still wins.
 */
export const sortRedirectsByProcessingOrder = (redirects: Redirect[]): Redirect[] => {
  const redirectsByKind: Record<RedirectSourceKind, Redirect[]> = { exact: [], partialWildcard: [], parameterOrWildcard: [] };
  for (const redirect of redirects) redirectsByKind[getRedirectSourceKind(redirect.source)].push(redirect);
  return [...redirectsByKind.exact, ...redirectsByKind.partialWildcard, ...redirectsByKind.parameterOrWildcard];
};

const MAX_REDIRECT_HOPS = 10;
const MARKDOWN_SUFFIX = '.md';
/** Pages the site makes itself. */
const SITE_FILES = new Set(['llms.txt', 'llms-full.txt', 'sitemap.xml', 'robots.txt']);

/** An address without its percent-encoding, as the site compares it; a malformed one is kept as written. */
export const decodeAddress = (address: string): string => address.split('/').map(decodeSegment).join('/');

const isServed = (path: string, { validPaths }: LinkLookup): boolean =>
  path === '' || validPaths.has(path) || SITE_FILES.has(path);

const findRedirectDestination = (path: string, { redirects }: LinkLookup): string | null => {
  for (const { source, destination } of redirects) {
    const params = matchRedirectPath(`/${path}`, source);
    if (params) return applyRedirectDestination(destination, params);
  }
  return null;
};

/**
 * The page an address opens. The site serves a page's Markdown at its address with `.md`, redirects included,
 * unless a page or a redirect is written for the `.md` address itself.
 */
export function toPagePath(address: string, lookup: LinkLookup): string {
  const path = decodeAddress(address);
  if (!path.endsWith(MARKDOWN_SUFFIX) || isServed(path, lookup)) return path;
  const hasOwnRedirect = lookup.redirects.some(
    ({ source }) => source.endsWith(MARKDOWN_SUFFIX) && matchRedirectPath(`/${path}`, source),
  );
  return hasOwnRedirect ? path : path.slice(0, -MARKDOWN_SUFFIX.length);
}

export type RedirectOutcome =
  /** `path` is null when the redirect leaves the site. `anchor` is the heading the redirect itself opens. */
  | { type: 'resolved'; path: string | null; anchor: string | null }
  | { type: 'not-found' }
  | { type: 'dead-end'; path: string }
  | { type: 'loop'; path: string; cycle: string[] };

/** Follows redirects until a page is reached, nothing matches, or the chain repeats itself. */
export function followRedirects(path: string, lookup: LinkLookup): RedirectOutcome {
  const visited = new Set<string>();
  let current = path;
  let anchor: string | null = null;

  while (!isServed(current, lookup)) {
    const destination = findRedirectDestination(current, lookup);
    if (destination === null) return visited.size === 0 ? { type: 'not-found' } : { type: 'dead-end', path: current };
    if (isWebAddress(destination)) return { type: 'resolved', path: null, anchor: null };

    const [address, fragment] = destination.split('#');
    anchor = fragment || anchor;
    current = toPagePath(normalizePath(address.split('?')[0]), lookup);
    if (visited.has(current) || visited.size === MAX_REDIRECT_HOPS) return toLoop(current, visited);
    visited.add(current);
  }
  return { type: 'resolved', path: current, anchor };
}

/** Names a cycle by its first member in the alphabet, so every way into it counts as one problem. */
function toLoop(reached: string, visited: ReadonlySet<string>): RedirectOutcome {
  const cycle = [...new Set([...visited, reached])].sort();
  return { type: 'loop', path: cycle[0], cycle };
}

// Ported from DocumentationAI-Backend/src/services/link-check/classifyLink.ts.
/**
 * Decide what a link points at, before any lookup.
 *
 * One subtlety drives most of this. On subpath deployments the app's `getHref`
 * *prepends* the subpath to every internal link at render time, so an author
 * writes `/setup` and the site serves `/docs/setup`. Authored paths are
 * therefore already subpath-free and must be compared as written — stripping
 * the base path from them would turn correct links into misses. It is removed
 * only from an address that spells it out: an absolute URL, or `!/path`.
 */

import { normalizePath } from '../helpers/navigation-pages.js';
import type { IgnoredScheme, LinkLookup, LinkTarget } from './linkCheck.types.js';
import { followRedirects, toPagePath } from './redirects.js';

const IGNORED_SCHEMES = new Set<string>(['mailto', 'tel', 'javascript', 'data']);
const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

/** Addresses of the reader's own computer, which documentation shows as examples. */
const LOCAL_HOST = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/;

/** A bare `#fragment` targets the page it is written on; an empty one targets nothing. */
function anchorOrIgnored(anchor: string | null): LinkTarget {
  return anchor ? { type: 'anchor-only', anchor } : { type: 'ignored', scheme: 'other' };
}

/** Split `path?query#anchor` into its path and anchor, discarding the query. */
export function splitTarget(value: string): { path: string; anchor: string | null } {
  const hashIndex = value.indexOf('#');
  const anchor = hashIndex === -1 ? null : value.slice(hashIndex + 1);
  const withoutHash = hashIndex === -1 ? value : value.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf('?');
  const path = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  return { path, anchor: anchor || null };
}

/** On a subpath deployment, a page of the site's host that is not in the docs, such as the company's `/pricing`. */
function isOutsideDocs(path: string, basePath: string): boolean {
  return Boolean(basePath) && path !== basePath && !path.startsWith(`${basePath}/`);
}

/** Remove the deployment's subpath prefix from an absolute-URL path. */
function stripBasePath(path: string, basePath: string): string {
  if (!basePath) return path;
  if (path === basePath) return '';
  if (path.startsWith(basePath + '/')) return path.slice(basePath.length + 1);
  return path;
}

/**
 * Remove a subpath that documentation.json doesn't declare: leading segments are
 * dropped until the rest opens a page. A path that never does stays as written.
 */
function stripUndeclaredBasePath(path: string, lookup: LinkLookup): string {
  const segments = path.split('/');
  const candidates = segments.map((_, index) => segments.slice(index).join('/'));
  const isPage = (candidate: string) => followRedirects(toPagePath(candidate, lookup), lookup).type === 'resolved';
  return candidates.find(isPage) ?? candidates.find(lookup.isMaybeApiPage) ?? path;
}

/**
 * Resolve `./x` and `../x` against the page the link sits on.
 *
 * `sourcePagePath` is a page path (`docs/guides/setup`), not a file path, so
 * the link resolves the way a browser resolves it against the URL.
 */
function resolveRelative(target: string, sourcePagePath: string): string {
  const base = sourcePagePath.split('/').slice(0, -1);
  const segments = target.split('/');

  for (const segment of segments) {
    if (segment === '.' || segment === '') continue;
    if (segment === '..') base.pop();
    else base.push(segment);
  }

  return base.join('/');
}

export function classifyLink(
  raw: string,
  sourcePagePath: string,
  lookup: LinkLookup,
): LinkTarget {
  const value = raw.trim();
  if (!value) return { type: 'ignored', scheme: 'other' };

  const basePath = normalizePath(lookup.basePath);

  if (value.startsWith('#')) return anchorOrIgnored(value.slice(1));

  const schemeMatch = SCHEME.exec(value);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (IGNORED_SCHEMES.has(scheme)) return { type: 'ignored', scheme: scheme as IgnoredScheme };
    if (scheme !== 'http' && scheme !== 'https') return { type: 'ignored', scheme: 'other' };
  }

  // Absolute URL, or protocol-relative `//host/path`.
  if (schemeMatch || value.startsWith('//')) {
    const url = safeUrl(value);
    if (!url) return { type: 'external', url: value };

    if (LOCAL_HOST.test(url.hostname)) return { type: 'ignored', scheme: 'other' };

    const hostPath = normalizePath(url.pathname);
    if (!lookup.ownHosts.has(url.hostname.toLowerCase()) || isOutsideDocs(hostPath, basePath)) {
      // Emit the absolute form: `//host/path` is not something fetch accepts,
      // and it is also what makes deduplication see one URL rather than two
      // spellings of it. The heading is left out, because it is not checked.
      url.hash = '';
      return { type: 'external', url: url.href };
    }

    // Same site spelled out in full: the address includes the subpath, so
    // remove it to recover the path as navigation stores it.
    const path = stripBasePath(hostPath, basePath);
    return { type: 'internal', path, anchor: url.hash ? url.hash.slice(1) : null };
  }

  // `!/path` bypasses base-path prepending in the app: it is a path of the site's host, the subpath included.
  if (value.startsWith('!/')) {
    const { path, anchor } = splitTarget(value.slice(1));
    const hostPath = normalizePath(path);
    // Another page of the host: which host serves it is not known here, so it is not checked
    if (isOutsideDocs(hostPath, basePath)) return { type: 'ignored', scheme: 'other' };
    const pagePath = basePath ? stripBasePath(hostPath, basePath) : stripUndeclaredBasePath(hostPath, lookup);
    return { type: 'internal', path: pagePath, anchor };
  }

  const { path, anchor } = splitTarget(value);

  if (!path) return anchorOrIgnored(anchor);

  if (path.startsWith('/')) {
    return { type: 'internal', path: normalizePath(path), anchor };
  }

  return {
    type: 'internal',
    path: normalizePath(resolveRelative(path, sourcePagePath)),
    anchor,
  };
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value.startsWith('//') ? `https:${value}` : value);
  } catch {
    return null;
  }
}

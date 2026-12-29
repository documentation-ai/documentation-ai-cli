/**
 * Build the lookup structure used for internal link resolution from a local
 * `documentation.json` configuration and any expanded local spec routes.
 */

import { canBeApiPage, type ApiPages } from '../helpers/api-pages.js';
import type { LinkLookup, Redirect } from './linkCheck.types.js';
import { sortRedirectsByProcessingOrder } from './redirects.js';

const EDGE_SLASHES = /^\/+|\/+$/g;
const SCHEME_PREFIX = /^https?:\/\//i;
const AFTER_HOST = /\/.*$/;

/** Single comparison form for every path: no leading slash, no trailing slash. */
export function normalizePath(value: string): string {
  return value.replace(EDGE_SLASHES, '');
}

/** Bare lowercase hostname, however the host was written. */
export function normalizeHost(host: string): string {
  return host.replace(SCHEME_PREFIX, '').replace(AFTER_HOST, '').toLowerCase();
}

/** A page declared in navigation or hidden.pages. */
export interface NavigationPage {
  /** URL path, normalized for link resolution. */
  pagePath: string;
  /** Repository path without extension, as declared in config. */
  filePath: string;
}

/**
 * Walk a navigation tree of any shape, reporting each page entry.
 * Structural walk catches `menus` and any nested container keys without
 * relying on a fixed list.
 */
function collectNavigationPages(
  node: unknown,
  add: (pagePath: string, filePath: string) => void,
): void {
  if (Array.isArray(node)) {
    for (const item of node) collectNavigationPages(item, add);
    return;
  }
  if (!node || typeof node !== 'object') return;

  const record = node as Record<string, unknown>;

  // `href` entries are outbound links, not pages.
  if (typeof record.path === 'string' && record.path && !record.href) {
    const slug = typeof record.slug === 'string' && record.slug ? record.slug : record.path;
    add(slug, record.path);
  }

  for (const value of Object.values(record)) {
    if (value && typeof value === 'object') collectNavigationPages(value, add);
  }
}

/**
 * Collect every page declared in `documentation.json` across the entire
 * `navigation` tree (including `menus`) and `hidden.pages`.
 */
export function navigationPages(config: unknown): NavigationPage[] {
  const byFilePath = new Map<string, NavigationPage>();

  const add = (pagePath: string, filePath: string) => {
    const cleanFilePath = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!byFilePath.has(cleanFilePath)) {
      byFilePath.set(cleanFilePath, {
        pagePath: normalizePath(pagePath),
        filePath: cleanFilePath,
      });
    }
  };

  if (config && typeof config === 'object') {
    const record = config as {
      navigation?: unknown;
      hidden?: { pages?: unknown };
      initialRoute?: unknown;
    };

    collectNavigationPages(record.navigation, add);

    if (Array.isArray(record.hidden?.pages)) {
      collectNavigationPages(record.hidden.pages, add);
    }
  }

  return [...byFilePath.values()];
}

export function buildLookup(
  config: Record<string, unknown>,
  pages: readonly NavigationPage[],
  apiPages: ApiPages,
): LinkLookup {
  const validPaths = new Set([...pages.map(({ pagePath }) => pagePath), ...apiPages.paths]);
  if (typeof config.initialRoute === 'string' && config.initialRoute.trim()) {
    validPaths.add(normalizePath(config.initialRoute.trim()));
  }

  const redirects = (Array.isArray(config.redirects) ? config.redirects : []).filter(
    (redirect): redirect is Redirect =>
      typeof redirect?.source === 'string' && redirect.source !== '' && typeof redirect.destination === 'string' && redirect.destination !== '',
  );
  const siteUrl = parseSiteUrl(config.url);
  const basePath = normalizePath(siteUrl?.pathname ?? '');

  return {
    validPaths,
    redirects: sortRedirectsByProcessingOrder(redirects),
    isMaybeApiPage: (path) => canBeApiPage(apiPages, path),
    ownHosts: new Set(siteUrl ? [siteUrl.hostname] : []),
    basePath: basePath && `/${basePath}`,
  };
}

function parseSiteUrl(url: unknown): URL | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const address = SCHEME_PREFIX.test(url) ? url.trim() : `https://${url.trim()}`;
  return URL.canParse(address) ? new URL(address) : null;
}

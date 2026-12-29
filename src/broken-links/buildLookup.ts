// Ported from DocumentationAI-Backend/src/services/link-check/buildLookup.ts.
/**
 * Build the lookup structure used for internal link resolution from a local
 * `documentation.json` configuration and any expanded local spec routes.
 */

import { canBeApiPage, type ApiPages } from '../helpers/api-pages.js';
import { normalizePath, type NavigationPage } from '../helpers/navigation-pages.js';
import type { LinkLookup, Redirect } from './linkCheck.types.js';
import { sortRedirectsByProcessingOrder } from './redirects.js';

const SCHEME_PREFIX = /^https?:\/\//i;
const AFTER_HOST = /\/.*$/;

/** Bare lowercase hostname, however the host was written. */
export function normalizeHost(host: string): string {
  return host.replace(SCHEME_PREFIX, '').replace(AFTER_HOST, '').toLowerCase();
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

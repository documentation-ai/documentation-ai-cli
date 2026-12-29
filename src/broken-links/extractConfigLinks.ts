// Ported from DocumentationAI-Backend/src/services/link-check/extractConfigLinks.ts.
/**
 * Pull links out of documentation.json.
 *
 * Pages are not the only place a site links from. The navbar's call-to-action
 * buttons, the header logo, the sidebar anchors, the footer, external navigation
 * entries and redirect destinations all produce clickable URLs that never appear
 * in any MDX file, so a page-only scan reports a clean site while its most
 * prominent button is dead.
 *
 * The navigation tree is walked structurally rather than through the container
 * keys: the shape nests differently per site, and a walk that assumes a layout
 * silently skips whatever it does not recognise.
 */

import { CONFIG_FILE } from '../utils/workspace-files.js';
import type { ExtractedLink } from './linkCheck.types.js';

type Push = (raw: unknown, kind: ExtractedLink['kind']) => void;

function pushInto(links: ExtractedLink[]): Push {
  return (raw, kind) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    // Config has no meaningful line/column without re-parsing the raw JSON, and
    // the path is enough to locate an entry in practice.
    links.push({ raw, kind, source: CONFIG_FILE, line: 0, column: 0 });
  };
}

export function extractConfigLinks(config: unknown): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  if (!config || typeof config !== 'object') return links;

  const record = config as Record<string, any>;
  const push = pushInto(links);

  push(record.navbar?.actions?.primary?.link, 'navbar-primary');

  for (const action of toList(record.navbar?.actions?.links)) push(action?.link, 'navbar-link');

  push(record['logo-href'], 'logo-href');

  visitNavigation(record.navigation, push);
  visitNavigation(record.global, push);
  visitNavigation(record.footer, push);

  for (const redirect of toList(record.redirects)) {
    // A destination carrying `:param` is a pattern, not a path. Resolving it
    // would report `/guides/:slug` as a missing page on every site that uses a
    // wildcard redirect. The concrete paths it produces are checked wherever
    // something actually links to them.
    if (isPattern(redirect?.destination)) continue;
    push(redirect?.destination, 'redirect-target');
  }

  return links;
}

const toList = (value: unknown): any[] => (Array.isArray(value) ? value : []);

function isPattern(value: unknown): boolean {
  return typeof value === 'string' && /:[a-z_]|\*/i.test(value.replace(/^https?:\/\//i, ''));
}

/**
 * Collect every outbound `href` at any depth of the navigation tree, of the
 * sidebar anchors (`global`) or of a footer, the site's or a language's own.
 * A footer's social links have no `href`: they are keyed by platform.
 *
 * Internal `path` entries are deliberately not collected. They are the same
 * data `buildLookup` derives the valid-path set from, so checking them against
 * that set could only ever confirm itself. A page without a file is reported as
 * `page_file_missing` instead.
 */
function visitNavigation(node: unknown, push: Push): void {
  if (Array.isArray(node)) {
    for (const item of node) visitNavigation(item, push);
    return;
  }
  if (!node || typeof node !== 'object') return;

  const record = node as Record<string, unknown>;
  push(record.href, 'nav-href');
  if (record.socials && typeof record.socials === 'object') {
    for (const url of Object.values(record.socials)) push(url, 'social-link');
  }

  for (const value of Object.values(record)) {
    if (value && typeof value === 'object') visitNavigation(value, push);
  }
}

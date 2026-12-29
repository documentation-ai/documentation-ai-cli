const EDGE_SLASHES = /^\/+|\/+$/g;

/** Single comparison form for every path: no leading slash, no trailing slash. */
export function normalizePath(value: string): string {
  return value.replace(EDGE_SLASHES, '');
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
function visitNavigationPages(
  node: unknown,
  add: (pagePath: string, filePath: string) => void,
): void {
  if (Array.isArray(node)) {
    for (const item of node) visitNavigationPages(item, add);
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
    if (value && typeof value === 'object') visitNavigationPages(value, add);
  }
}

/**
 * Collect every page declared in `documentation.json` across the entire
 * `navigation` tree (including `menus`) and `hidden.pages`.
 */
export function listNavigationPages(config: unknown): NavigationPage[] {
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
    };

    visitNavigationPages(record.navigation, add);

    if (Array.isArray(record.hidden?.pages)) {
      visitNavigationPages(record.hidden.pages, add);
    }
  }

  return [...byFilePath.values()];
}

// Ported from DocumentationAI-Backend/src/services/link-check/linkCheck.types.ts.
/**
 * Shared vocabulary for the local broken link checker.
 *
 * Extraction, resolution and reporting are separate pure steps that only meet
 * through these types.
 */

/** Where a link was written. Determines how it is reported, not how it resolves. */
export type LinkKind =
  | 'md-link' //  [text](/path)
  | 'md-image' //  ![alt](/img.png)
  | 'md-definition' //  [id]: /path
  | 'jsx-href' //  <a href> / <Card href> / any component
  | 'jsx-src' //  <img src> / <source src> / any component
  | 'nav-href' //  documentation.json navigation entry, sidebar anchor or footer link
  | 'nav-path' //  documentation.json navigation page path
  | 'navbar-primary' //  navbar.actions.primary.link
  | 'navbar-link' //  navbar.actions.links[].link
  | 'logo-href' //  logo-href
  | 'social-link' //  footer.socials, a language's own footer included
  | 'redirect-target'; //  redirects[].destination

/**
 * Kinds that point at an asset rather than a page.
 *
 * Checked against the confined local workspace directory when non-external;
 * remote http(s) asset URLs are skipped.
 */
export const IMAGE_LINK_KINDS: ReadonlySet<LinkKind> = new Set(['md-image', 'jsx-src']);

/** A link exactly as authored, before any interpretation. */
export interface ExtractedLink {
  /** The href/src/url verbatim — never normalized at extraction time. */
  raw: string;
  kind: LinkKind;
  /** File path the link was found in. For config links, 'documentation.json'. */
  source: string;
  /** 1-indexed. 0 when the source has no meaningful position (config files). */
  line: number;
  /** 1-indexed. 0 when unknown. */
  column: number;
  /** JSX element name, when the link came from a component. */
  component?: string;
}

/** Schemes the checker never follows. `other` covers anything not http(s). */
export type IgnoredScheme = 'mailto' | 'tel' | 'javascript' | 'data' | 'other';

/**
 * What a link points at, decided before any lookup.
 *
 * Links whose value is a JSX expression are dropped during extraction rather
 * than classified — there is no static value to judge.
 */
export type LinkTarget =
  | { type: 'internal'; path: string; anchor: string | null }
  | { type: 'anchor-only'; anchor: string }
  | { type: 'external'; url: string }
  | { type: 'ignored'; scheme: IgnoredScheme };

/** Why a link was reported. */
export type FindingReason =
  | 'page_not_found'
  | 'page_file_missing'
  | 'page_not_read'
  | 'api_page_not_checked'
  | 'asset_not_found'
  | 'redirect_target_missing'
  | 'redirect_loop'
  | 'anchor_not_found'
  | 'external_not_found'
  | 'external_unverified'
  | 'external_not_checked';

/**
 * How much confidence a finding carries.
 */
export type FindingStatus = 'broken' | 'unverified' | 'not_checked';

/**
 * Status follows from the reason, so findings carry only the reason and the
 * status is derived.
 */
export const FINDING_STATUS: Record<FindingReason, FindingStatus> = {
  page_not_found: 'broken',
  page_file_missing: 'broken',
  page_not_read: 'broken',
  api_page_not_checked: 'unverified',
  asset_not_found: 'broken',
  redirect_target_missing: 'broken',
  redirect_loop: 'broken',
  anchor_not_found: 'broken',
  external_not_found: 'broken',
  external_unverified: 'unverified',
  external_not_checked: 'not_checked',
};

export interface Finding {
  link: ExtractedLink;
  /**
   * Normalized destination, used to group findings that share a cause: one
   * moved page linked from N places is one problem, not N.
   */
  targetKey: string;
  reason: FindingReason;
  /** HTTP status, for external findings. */
  httpStatus?: number;
  detail?: string;
}

export interface Redirect {
  source: string;
  destination: string;
}

/**
 * Everything needed to decide whether an internal link resolves.
 */
export interface LinkLookup {
  /** Every servable page path, normalized (no leading slash, no trailing slash). */
  validPaths: Set<string>;
  /** In the order the site tries them. */
  redirects: Redirect[];
  /** Whether a page may come from an API spec that could not be read. */
  isMaybeApiPage: (path: string) => boolean;
  /** Hosts that mean "this site" — an absolute link to one resolves internally. */
  ownHosts: Set<string>;
  /** Subpath prefix for subpath deployments (e.g. '/docs'), '' otherwise. */
  basePath: string;
}

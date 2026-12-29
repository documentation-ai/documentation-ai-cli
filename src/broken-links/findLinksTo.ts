import { classifyLink } from './classifyLink.js';
import type { ExtractedLink, LinkLookup, LinkTarget } from './linkCheck.types.js';
import { followRedirects, toPagePath } from './redirects.js';
import { toAddress } from './resolveLinks.js';

export interface LinksOnPage {
  /** The page's address, which relative links start from. */
  pagePath: string;
  links: ExtractedLink[];
}

/** What a link opens: an address outside the site, or pages, as written and where redirects lead. */
interface Destination {
  addresses: Set<string>;
  anchor: string | null;
}

function toDestination(target: LinkTarget, pagePath: string, lookup: LinkLookup): Destination | null {
  if (target.type === 'ignored') return null;
  if (target.type === 'external') return { addresses: new Set([target.url]), anchor: null };
  if (target.type === 'anchor-only') return { addresses: new Set([pagePath]), anchor: target.anchor };

  const written = toPagePath(target.path, lookup);
  const outcome = followRedirects(written, lookup);
  const landed = outcome.type === 'resolved' && outcome.path !== null ? outcome.path : written;
  return { addresses: new Set([written, landed]), anchor: target.anchor };
}

function getTargetAddress(target: LinkTarget, lookup: LinkLookup): string | null {
  if (target.type === 'internal') return toPagePath(target.path, lookup);
  return target.type === 'external' ? target.url : null;
}

/** Every link that opens `requested`: a page, a page's heading, a redirect, `#heading` on any page, a web address or an image. */
export function findLinksTo(requested: string, pages: readonly LinksOnPage[], lookup: LinkLookup): ExtractedLink[] {
  const target = classifyLink(requested, '', lookup);
  const isAnyPage = target.type === 'anchor-only';
  const targetAddress = getTargetAddress(target, lookup);
  const targetAnchor = target.type === 'internal' || target.type === 'anchor-only' ? target.anchor : null;

  return pages.flatMap(({ pagePath, links }) =>
    links.filter((link) => {
      if (link.raw.trim() === requested) return true;
      const destination = toDestination(classifyLink(toAddress(link), pagePath, lookup), pagePath, lookup);
      if (!destination || (targetAnchor && destination.anchor !== targetAnchor)) return false;
      return isAnyPage || (targetAddress !== null && destination.addresses.has(targetAddress));
    }),
  );
}

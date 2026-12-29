// Ported from DocumentationAI-Backend/src/services/link-check/anchors.ts.
/**
 * The set of `#fragment` targets a page actually offers.
 *
 * A link's anchor resolves against the `id` attributes in the delivered HTML,
 * which come from rehype-slug, and that slugs heading text with github-slugger.
 *
 * rehype-slug keeps repeated dashes, but the app's Heading component collapses
 * them as it renders, so `## API — Reference` is served as `id="api-reference"`.
 *
 * The slugger is stateful by design: repeated headings become `options`,
 * `options-1`, `options-2`. That is why headings arrive as an ordered list
 * rather than a set — slugging them in any other order produces different ids.
 */

import GithubSlugger from 'github-slugger';

import { collapseDashes, toHeadingId } from '../helpers/heading-id.js';
import type { AnchorSources } from './extractLinks.js';

/**
 * Every `#fragment` a page answers to.
 *
 * Headings are slugged with one shared slugger in document order, because
 * rehype-slug disambiguates repeats as `-1`, `-2` and can only do so if it sees
 * them in the order the page does. Component titles and explicit ids do not
 * consume a slot in that sequence: rehype-slug assigns ids only to headings
 * that lack one, so an element bringing its own never shifts the numbering
 * around it.
 */
export function buildAnchorSet(sources: AnchorSources): Set<string> {
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();

  for (const heading of sources.headings) {
    const slug = collapseDashes(slugger.slug(heading));
    if (slug) anchors.add(slug);
  }

  // Component titles mint ids by the component rule, not rehype-slug's.
  for (const title of sources.componentTitles) {
    const slug = toHeadingId(title);
    if (slug) anchors.add(slug);
  }

  for (const id of sources.explicitIds) {
    if (id) anchors.add(id);
  }

  return anchors;
}

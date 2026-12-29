// Ported from DocumentationAI-Backend/src/helpers/heading-id.ts.
import GithubSlugger from 'github-slugger';

/** A slug as the docs site writes it in an id: no repeated dashes, and none at its ends. Mirrors `normalizeId` in the app's Heading.tsx. */
export function collapseDashes(slug: string): string {
  return slug.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * The anchor id the docs site gives a component title rendered as a heading —
 * a Step or Expandable at h2/h3, an Update label. Mirrors `toHeadingId` in the
 * app: each component slugs with its own slugger, so a repeated title keeps the
 * same id, while the page's headings share one and get `-1`, `-2`.
 */
export function toHeadingId(title: string): string {
  return collapseDashes(new GithubSlugger().slug(title));
}

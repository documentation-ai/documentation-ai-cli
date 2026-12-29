/**
 * Pull every link and anchor target out of one MDX page using mdast so links
 * inside fenced blocks and inline code are never falsely reported.
 */

import type { Position } from 'unist';
import { visit } from 'unist-util-visit';
import { toString } from 'mdast-util-to-string';

import type { MdxConfig } from '../helpers/mdx-config.js';
import { parsePageSource } from '../helpers/page-source.js';
import type { ExtractedLink, LinkKind } from './linkCheck.types.js';

/** Attributes whose string value is a link, whatever component carries them. */
const LINK_ATTRIBUTES: Record<string, LinkKind> = {
  href: 'jsx-href',
  src: 'jsx-src',
};

/**
 * Components that turn a prop into an anchor id.
 */
const ANCHOR_COMPONENTS: Record<
  string,
  { attribute: string; when?: (attributes: Map<string, string>) => boolean }
> = {
  Step: {
    attribute: 'title',
    when: (attributes) => {
      const type = attributes.get('title-type') ?? attributes.get('titleType') ?? 'p';
      return type !== 'p';
    },
  },
  Expandable: {
    attribute: 'title',
    when: (attributes) => {
      const type = attributes.get('title-type');
      return type === 'h2' || type === 'h3';
    },
  },
  Update: { attribute: 'label' },
};

/** The props that name a ParamField, in the order the site looks for one: it renders the field with the id `body-name`. */
const PARAM_FIELD_LOCATIONS = ['path', 'query', 'header', 'body'];

/** JSX-authored headings, which rehype-slug slugs like markdown ones. */
const JSX_HEADING = /^h[1-6]$/;

const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/;
const SNIPPET_IMPORT = /^\s*import\s.+from\s+["']\/?snippets\//m;
const NON_NEWLINE = /[^\n]/g;

/** Detach a sliced string from the full page source to avoid retaining buffers. */
function detach(value: string): string {
  return value.length < 13 ? value : Buffer.from(value).toString();
}

/**
 * Replace a leading frontmatter block with the same number of newlines so
 * reported line numbers continue to match the original file.
 */
function blankFrontmatter(content: string): string {
  const match = FRONTMATTER.exec(content);
  if (!match) return content;
  return match[0].replace(NON_NEWLINE, '') + content.slice(match[0].length);
}

/** The raw material `buildAnchorSet` turns into a page's `#fragment` targets. */
export interface AnchorSources {
  /** Heading text in document order — one shared slugger, repeats disambiguated. */
  headings: string[];
  /** Component props that mint ids — each slugged independently. */
  componentTitles: string[];
  /** `id` attributes, which are anchor targets verbatim. */
  explicitIds: string[];
}

export interface ExtractLinksResult extends AnchorSources {
  links: ExtractedLink[];
  /** The page imports snippets, whose headings are on the page too. */
  hasSnippets: boolean;
}

/**
 * Extract links and anchor sources from one page in a single pass.
 */
export function extractLinks(
  content: string,
  source: string,
  config?: MdxConfig,
): ExtractLinksResult {
  const links: ExtractedLink[] = [];
  const headings: string[] = [];
  const componentTitles: string[] = [];
  const explicitIds: string[] = [];
  let hasSnippets = false;

  const tree = parsePageSource(blankFrontmatter(content), config);

  const push = (
    raw: string,
    kind: LinkKind,
    position: Position | undefined,
    component?: string,
  ) => {
    if (!raw) return;
    links.push({
      raw: detach(raw),
      kind,
      source,
      line: position?.start?.line ?? 0,
      column: position?.start?.column ?? 0,
      component,
    });
  };

  visit(tree, (node: any) => {
    switch (node.type) {
      case 'mdxjsEsm':
        hasSnippets ||= SNIPPET_IMPORT.test(node.value);
        return;

      case 'link':
        push(node.url, 'md-link', node.position);
        return;

      case 'image':
        push(node.url, 'md-image', node.position);
        return;

      case 'definition':
        push(node.url, 'md-definition', node.position);
        return;

      case 'heading': {
        const text = toString(node, { includeImageAlt: false }).trim();
        if (text) headings.push(detach(text));
        return;
      }

      case 'mdxJsxFlowElement':
      case 'mdxJsxTextElement': {
        const attributes = collectAttributes(node);

        for (const [name, value] of attributes) {
          const kind = LINK_ATTRIBUTES[name];
          if (kind) {
            push(value, kind, node.position, node.name ?? undefined);
          }
        }

        const id = attributes.get('id');
        if (id) explicitIds.push(detach(id));

        const name: string = node.name ?? '';
        if (name === 'ParamField') {
          const location = PARAM_FIELD_LOCATIONS.find((attribute) => attributes.get(attribute));
          if (location) explicitIds.push(detach(`${location}-${attributes.get(location)}`));
          return;
        }

        if (JSX_HEADING.test(name) && !id) {
          const text = toString(node, { includeImageAlt: false }).trim();
          if (text) headings.push(detach(text));
          return;
        }

        const anchorSource = ANCHOR_COMPONENTS[name];
        if (anchorSource && !id) {
          const title = attributes.get(anchorSource.attribute);
          if (title && (!anchorSource.when || anchorSource.when(attributes))) {
            componentTitles.push(detach(title));
          }
        }
        return;
      }
    }
  });

  return { links, headings, componentTitles, explicitIds, hasSnippets };
}

function collectAttributes(node: any): Map<string, string> {
  const attributes = new Map<string, string>();

  for (const attribute of node.attributes ?? []) {
    if (attribute.type !== 'mdxJsxAttribute') continue;
    if (typeof attribute.value !== 'string') continue;
    attributes.set(attribute.name, attribute.value);
  }

  return attributes;
}

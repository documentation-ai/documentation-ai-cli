// Ported from DocumentationAI-Backend/src/helpers/mdx-parser.ts.
import { compile } from '@mdx-js/mdx';

import { remarkPluginsFor, type MdxConfig } from './mdx-config.js';
import { parsePageSource } from './page-source.js';

const FRONTMATTER_FENCE = '---';

export function opensWithFrontmatter(lines: string[]): boolean {
  return lines[0]?.trim() === FRONTMATTER_FENCE;
}

/**
 * The line that closes the frontmatter, or -1 when it never closes. There is
 * no length limit: a `jsonld` block alone runs to dozens of lines.
 */
export function findFrontmatterClosingLine(lines: string[]): number {
  return lines.findIndex((line, index) => index > 0 && line.trim() === FRONTMATTER_FENCE);
}

/**
 * The frontmatter replaced by empty lines. Its YAML is not MDX — a `{ … }` map
 * or a `<` in a description would fail to compile — and keeping the line count
 * keeps compile errors pointing at the right line of the file.
 */
export function blankOutFrontmatter(mdxContent: string): string {
  const lines = mdxContent.split('\n');
  if (!opensWithFrontmatter(lines)) return mdxContent;

  const closingLine = findFrontmatterClosingLine(lines);
  if (closingLine === -1) return mdxContent;

  return lines.map((line, index) => (index <= closingLine ? '' : line)).join('\n');
}

/** Compiles a page as the docs site does, and throws what the site would stop on. */
export async function compileMdx(mdxContent: string, config: MdxConfig): Promise<void> {
  const source = blankOutFrontmatter(mdxContent);
  await compile(source, { format: 'mdx', remarkPlugins: remarkPluginsFor(config) });
  parsePageSource(source, config);
}

// Ported from DocumentationAI-Backend/src/helpers/page-source.ts.
import type { Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { mathFromMarkdown } from 'mdast-util-math';
import { mdxFromMarkdown } from 'mdast-util-mdx';
import { gfm } from 'micromark-extension-gfm';
import { math } from 'micromark-extension-math';
import { mdxjs } from 'micromark-extension-mdxjs';
import { visit } from 'unist-util-visit';

import { DEFAULT_MDX_CONFIG, type MdxConfig } from './mdx-config.js';

interface MathSpan {
  start: number;
  end: number;
  type: 'math' | 'inlineMath';
  value: string;
}

/**
 * A page's MDX as mdast, parsed with GFM, MDXJS, and (when `config.math` is true)
 * math extensions, matching DocumentationAI-Backend.
 */
export function parsePageSource(
  source: string,
  config: MdxConfig = DEFAULT_MDX_CONFIG,
): Root {
  const extensions = config.math ? [gfm(), mdxjs(), math()] : [gfm(), mdxjs()];
  const mdastExtensions = config.math
    ? [gfmFromMarkdown(), mdxFromMarkdown(), mathFromMarkdown()]
    : [gfmFromMarkdown(), mdxFromMarkdown()];
  return fromMarkdown(source, { extensions, mdastExtensions });
}

/** The math nodes remark-math/micromark-extension-math reads in a page; none when it does not parse. */
function mathIn(content: string): MathSpan[] {
  let tree: Root;
  try {
    tree = parsePageSource(content, { math: true });
  } catch {
    return [];
  }
  const found: MathSpan[] = [];
  visit(tree, (node: unknown) => {
    const typed = node as {
      type?: string;
      value?: unknown;
      position?: { start?: { offset?: number }; end?: { offset?: number } };
    };
    if (typed.type !== 'math' && typed.type !== 'inlineMath') return;
    const start = typed.position?.start?.offset;
    const end = typed.position?.end?.offset;
    if (typeof start === 'number' && typeof end === 'number') {
      found.push({
        start,
        end,
        type: typed.type,
        value: String(typed.value ?? ''),
      });
    }
  });
  return found;
}

/**
 * The content with its math blanked, every line kept in place, for checks that
 * read prose on a site that renders math.
 */
export function blankLatexMath(content: string): string {
  let blanked = content;
  for (const { start, end } of mathIn(content)) {
    blanked =
      blanked.slice(0, start) +
      content.slice(start, end).replace(/[^\n]/g, ' ') +
      blanked.slice(end);
  }
  return blanked;
}

/**
 * Whether a page holds LaTeX math: a display equation, or inline math holding a
 * TeX command such as `\frac`, other than two prices around a path such as
 * `$5 at C:\Users and $10`.
 */
export function containsLatexMath(content: string): boolean {
  return mathIn(content).some(({ type, value, end }) => {
    if (type === 'math') return true;
    const isTextBetweenDollarAmounts =
      /^\d/.test(value) && /^\d/.test(content.charAt(end));
    return /\\[A-Za-z]/.test(value) && !isTextBetweenDollarAmounts;
  });
}

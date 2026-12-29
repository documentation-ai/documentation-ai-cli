// Ported from DocumentationAI-Backend/src/helpers/mdx-config.ts.
import remarkMath from 'remark-math';

/**
 * The documentation.json settings that change how a page's MDX is read. Resolved once and passed
 * as one `config`; a new setting adds a field here, not an argument to every check.
 */
export interface MdxConfig {
  /** `math.latex`: `$…$` and `$$…$$` are LaTeX math. Off unless true, as "$5 and $10" would read as a formula. */
  math: boolean;
}

/** Default MDX settings when a workspace has no documentation.json math setting. */
export const DEFAULT_MDX_CONFIG: MdxConfig = { math: false };

/** The MDX settings of a documentation.json; the defaults when there is none. */
export function mdxConfigOf(documentationJson: unknown): MdxConfig {
  return {
    math:
      (documentationJson as { math?: { latex?: unknown } } | null | undefined)?.math?.latex ===
      true,
  };
}

/** The remark plugins a page compiles with, matching DocumentationAI-Backend. */
export function remarkPluginsFor(config: MdxConfig) {
  return config.math ? [remarkMath] : [];
}

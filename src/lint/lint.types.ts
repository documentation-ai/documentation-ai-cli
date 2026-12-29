// Ported from DocumentationAI-Backend/src/services/lint/lint.types.ts.
export type LintSeverity = 'suggestion' | 'warning' | 'error';

/**
 * One place a rule matched, positioned in the page's own source.
 */
export type LintFinding = {
  /** Page path, relative to the documentation root. */
  path: string;
  /** 1-indexed. */
  line: number;
  /** 1-indexed column of the first matched character. */
  column: number;
  /** 1-indexed column of the last matched character. */
  endColumn: number;
  /** The rule as Vale names it, `Style.Rule`. */
  rule: string;
  severity: LintSeverity;
  message: string;
  /** The text the rule matched. */
  match: string;
};

/** A page Vale could not read, so it has no findings rather than none found. */
export type UnreadablePage = {
  path: string;
  reason: string;
};

export interface LintReport {
  /** Sorted by path, line, column and rule, so the same input gives the same report. */
  findings: LintFinding[];
  unreadablePages: UnreadablePage[];
  pagesLinted: number;
  valeVersion: string;
}

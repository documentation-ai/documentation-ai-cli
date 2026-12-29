// Ported from DocumentationAI-Backend/src/services/lint/acceptedWords.ts.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { findFrontmatterClosingLine, opensWithFrontmatter } from '../helpers/mdx-parser.js';
import { leavesWorkspace } from '../utils/workspace-files.js';
import { DEFAULT_ACCEPTED_WORDS, PROJECT_VOCABULARY_DIRECTORY } from './defaultConfig.js';
import type { LintFinding } from './lint.types.js';
import {
  CUSTOM_CONFIG_FILE,
  isReachedWithoutLink,
  isRegularFile,
  readConfigEntries,
} from './valeConfig.js';

const ACCEPTED_WORDS_FILE = 'accept.txt';
/** Vale's flag, at the start of a vocabulary line, for a word accepted in any casing. */
const ANY_CASING_FLAG = '(?i)';
/** A group repeated without bound or by count, such as `(a+)+`; an optional group, `(s)?`, is safe. */
const REPEATED_GROUP = /\)[*+{]/;
/** A repeat without an upper bound: `*`, `+` or `{2,}`. */
const OPEN_ENDED_REPEAT = /[*+]|\{\d+,\}/g;
/** More open-ended repeats than this, as in `\w*\w*!`, can take minutes on one line. */
const MAX_OPEN_ENDED_REPEATS = 1;
/** Half of a character outside the UTF-16 unit range, such as an emoji. */
const SURROGATE = /[\uD800-\uDFFF]/;

/** A page's text as findings are placed in it. */
interface PageText {
  lines: string[];
  /** The line number the frontmatter closes on, 0 without frontmatter. */
  frontmatterEnd: number;
}

/** Where a text has an accepted word: 0-indexed characters, the last one included. */
interface AcceptedRange {
  start: number;
  end: number;
}

function withoutQuotes(value: string | undefined): string | undefined {
  return value?.replace(/^"(.*)"$/, '$1');
}

/**
 * The file a documentation keeps the words it accepts in, one a line, relative
 * to its root: where a word goes so Linting stops reporting it as a spelling
 * mistake. Without a `.vale.ini` that is the documentation's own vocabulary;
 * with one, the first vocabulary it names, under its styles folder.
 *
 * Null when the configuration names no vocabulary or no styles folder, or
 * cannot be read: a word accepted anywhere would change nothing.
 */
export function findAcceptedWordsPath(documentationDirectory: string): string | null {
  const configPath = join(documentationDirectory, CUSTOM_CONFIG_FILE);
  if (!isRegularFile(configPath)) return `${PROJECT_VOCABULARY_DIRECTORY}/${ACCEPTED_WORDS_FILE}`;

  try {
    const entries = readConfigEntries(readFileSync(configPath, 'utf8'));
    // The styles folder as the run's own configuration reads it: the last one written
    const stylesPath = withoutQuotes(entries.filter((entry) => entry.key === 'StylesPath').at(-1)?.value);
    // The vocabularies are read from above the first section only
    const vocabulary = withoutQuotes(entries.find((entry) => entry.section === '' && entry.key === 'Vocab')?.value)
      ?.split(',')[0]
      .trim();
    if (!stylesPath || !vocabulary || leavesWorkspace(stylesPath)) return null;
    // As the file tree names it: `./styles` and `styles/` are the folder `styles`
    return posix.join(stylesPath, 'config', 'vocabularies', vocabulary, ACCEPTED_WORDS_FILE);
  } catch {
    // The run itself says what is wrong with a configuration that cannot be read
    return null;
  }
}

/** How many repeats without an upper bound a word has, not counting escaped characters and character classes. */
function countOpenEndedRepeats(source: string): number {
  return source.replace(/\\./g, '').replace(/\[[^\]]*\]/g, '').match(OPEN_ENDED_REPEAT)?.length ?? 0;
}

/**
 * A line of accept.txt as Vale reads it: a pattern, matched in its own casing
 * unless it starts with `(?i)`. Null for a pattern JavaScript cannot read, or
 * one with a repeated group or more than one open-ended repeat, which can take
 * JavaScript's matcher exponential time on a single line where Vale's never
 * does: Vale still applies such a word.
 */
function toAcceptedWordPattern(line: string): RegExp | null {
  const isAnyCasing = line.startsWith(ANY_CASING_FLAG);
  const source = isAnyCasing ? line.slice(ANY_CASING_FLAG.length) : line;
  if (REPEATED_GROUP.test(source) || countOpenEndedRepeats(source) > MAX_OPEN_ENDED_REPEATS) return null;
  try {
    return new RegExp(source, isAnyCasing ? 'gi' : 'g');
  } catch {
    return null;
  }
}

/** The documentation's own accepted words, from its file when that is a file of the documentation itself. */
function readOwnAcceptedWords(documentationDirectory: string): string[] {
  const acceptedWordsPath = findAcceptedWordsPath(documentationDirectory);
  if (!acceptedWordsPath) return [];
  const filePath = join(documentationDirectory, acceptedWordsPath);
  const isOwnFile = isRegularFile(filePath) && isReachedWithoutLink(documentationDirectory, acceptedWordsPath);
  return isOwnFile ? readFileSync(filePath, 'utf8').split(/\r?\n/) : [];
}

/** The words a run accepts: the documentation's own, and without a Linting configuration the default ones too. */
function readAcceptedWordPatterns(documentationDirectory: string): RegExp[] {
  const ownWords = readOwnAcceptedWords(documentationDirectory);
  const usesDefaultConfig = !isRegularFile(join(documentationDirectory, CUSTOM_CONFIG_FILE));
  return [...(usesDefaultConfig ? DEFAULT_ACCEPTED_WORDS : []), ...ownWords]
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map(toAcceptedWordPattern)
    .filter((pattern): pattern is RegExp => pattern !== null);
}

/** A page's lines, and the line number its frontmatter closes on (0 without frontmatter). */
function readPageText(documentationDirectory: string, pagePath: string): PageText {
  const lines = readFileSync(join(documentationDirectory, pagePath), 'utf8').split(/\r?\n/);
  const closingIndex = opensWithFrontmatter(lines) ? findFrontmatterClosingLine(lines) : -1;
  return { lines, frontmatterEnd: closingIndex + 1 };
}

/**
 * The text a finding's columns count in: its line, or, for a frontmatter
 * value Vale folds (`description: >-`), the line with each following indented
 * line after a space. Null when the match is in neither at its columns, or is
 * empty: such a finding is kept.
 */
function getFindingText(finding: LintFinding, { lines, frontmatterEnd }: PageText): string | null {
  if (!finding.match) return null;
  const isMatchAtColumns = (text: string) =>
    Array.from(text).slice(finding.column - 1, finding.endColumn).join('') === finding.match;
  const line = lines[finding.line - 1] ?? '';
  if (isMatchAtColumns(line)) return line;
  if (finding.line >= frontmatterEnd) return null;

  let foldedText = line;
  let foldedLength = Array.from(line).length;
  for (const nextLine of lines.slice(finding.line, frontmatterEnd - 1)) {
    if (!/^\s+\S/.test(nextLine)) break;
    const foldedLine = ` ${nextLine.trim()}`;
    foldedText += foldedLine;
    foldedLength += Array.from(foldedLine).length;
    if (foldedLength >= finding.endColumn) return isMatchAtColumns(foldedText) ? foldedText : null;
  }
  return null;
}

/** Whether a match stays within its word, or the words the entry itself spans: `Docs.*` never runs over the rest of a line. */
function isWithinItsWords(match: string, pattern: RegExp): boolean {
  return !/\s/.test(match) || /\s|\\s/.test(pattern.source);
}

/** Where a text has accepted words, as 0-indexed characters, the last one included, as Vale counts columns. */
function findAcceptedRanges(text: string, acceptedWordPatterns: RegExp[]): AcceptedRange[] {
  // A string index counts UTF-16 units; only text with a character outside them needs counting again
  const toCharacter = SURROGATE.test(text)
    ? (index: number) => Array.from(text.slice(0, index)).length
    : (index: number) => index;
  return acceptedWordPatterns.flatMap((pattern) =>
    Array.from(text.matchAll(pattern), (accepted): AcceptedRange | null => {
      if (!accepted[0] || !isWithinItsWords(accepted[0], pattern)) return null;
      const start = toCharacter(accepted.index);
      return { start, end: toCharacter(accepted.index + accepted[0].length) - 1 };
    }).filter((range): range is AcceptedRange => range !== null),
  );
}

/**
 * Leaves out the findings that sit inside a word the documentation accepts.
 * Vale lets an accepted word through only where a rule looks at whole words;
 * a rule that matches part of one, such as Google's spacing rule on the "n.A"
 * in "Documentation.AI", still reports it, and accepting the word again
 * cannot stop it.
 */
export function dropFindingsInsideAcceptedWords(
  documentationDirectory: string,
  findings: LintFinding[],
): LintFinding[] {
  if (findings.length === 0) return findings;
  const acceptedWordPatterns = readAcceptedWordPatterns(documentationDirectory);
  if (acceptedWordPatterns.length === 0) return findings;

  const pages = new Map<string, PageText>();
  const acceptedRangesByText = new Map<string, AcceptedRange[]>();
  return findings.filter((finding) => {
    let page = pages.get(finding.path);
    if (!page) {
      page = readPageText(documentationDirectory, finding.path);
      pages.set(finding.path, page);
    }
    const text = getFindingText(finding, page);
    if (text === null) return true;
    let acceptedRanges = acceptedRangesByText.get(text);
    if (!acceptedRanges) {
      acceptedRanges = findAcceptedRanges(text, acceptedWordPatterns);
      acceptedRangesByText.set(text, acceptedRanges);
    }
    return !acceptedRanges.some(({ start, end }) => start <= finding.column - 1 && finding.endColumn - 1 <= end);
  });
}

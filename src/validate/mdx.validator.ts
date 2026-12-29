import matter from 'gray-matter';
import { visit } from 'unist-util-visit';

import { DEFAULT_MDX_CONFIG, type MdxConfig } from '../helpers/mdx-config.js';
import {
  blankOutFrontmatter,
  compileMdx,
  findFrontmatterClosingLine,
  opensWithFrontmatter,
} from '../helpers/mdx-parser.js';
import {
  blankLatexMath,
  containsLatexMath,
  parsePageSource,
} from '../helpers/page-source.js';
import { getErrorMessage } from '../utils/errors.js';
import { statConfinedFile } from '../utils/workspace-files.js';
import { checkPublishedMedia } from './asset-checks.js';
import type { ValidationFinding } from './types.js';

/**
 * Custom MDX components supported by Documentation.AI.
 * Ported from DocumentationAI-Backend/src/trigger/services/deployment/mdxValidation.service.ts.
 */
const ALLOWED_CUSTOM_COMPONENTS = new Set([
  // API documentation
  'AuthParams',
  'AuthType',
  'BodyParams',
  'ContentType',
  'ParamField',
  'ResponseField',
  'Request',
  'Response',

  // Layout & structure
  'Card',
  'CollectionList',
  'CollectionContent',
  'Columns',
  'Steps',
  'Step',
  'Tabs',
  'Tab',
  'Expandable',
  'ExpandableGroup',

  // Content
  'Badge',
  'Callout',
  'CodeBlock',
  'CodeGroup',
  'Icon',
  'Iframe',
  'Image',
  'MermaidDiagram',
  'Prompt',
  'Script',
  'SVG',
  'Tooltip',
  'Update',
  'Video',

  // Board (Kanban)
  'Board',
  'BoardColumn',
  'BoardCard',

  // Navigation
  'Link',

  // API playground (injected dynamically)
  'PlaygroundComponent',
  'WebSocketPlayground',
  'GraphQLPlayground',
]);

const MATH_OFF_HINT =
  'This page uses math ($…$), which this site does not render (math.latex is off): its LaTeX shows as text and its braces are read as code. Turn on Render math in Site Config → Brand & Theme, or remove the math.';

const MEDIA_JSX_TAGS = new Set(['img', 'Image', 'Video', 'Audio', 'SVG']);
const MEDIA_ATTR_NAMES = new Set(['src', 'light', 'dark', 'poster']);

interface LineFinding {
  line?: number;
  column?: number;
  message: string;
}

/**
 * Blank code blocks and inline code in content, keeping every line in place so
 * line numbers stay valid.
 */
function stripCodeContent(content: string): string {
  const lines = content.split('\n');
  const result: string[] = [];
  let inCodeBlock = false;
  let codeBlockBackticks = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const backtickMatch = trimmed.match(/^(`{3,})/);
    if (backtickMatch) {
      const count = backtickMatch[1].length;
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeBlockBackticks = count;
      } else if (count >= codeBlockBackticks && trimmed === '`'.repeat(count)) {
        inCodeBlock = false;
        codeBlockBackticks = 0;
      }
      result.push('');
      continue;
    }
    result.push(inCodeBlock ? '' : line.replace(/`[^`]+`/g, ''));
  }

  return result.join('\n');
}

const FRONTEND_REWRITTEN_QUOTE_FORMS = [
  {
    pattern: /="[^"]*&#x22;[^"]*"/,
    message:
      'HTML quote entity &#x22; inside double-quoted JSX attribute is decoded to a raw quote before rendering and breaks the tag. Write the quote as &quot; instead.',
  },
  {
    pattern: /='[^']*&#x27;[^']*'/,
    message:
      'HTML quote entity &#x27; inside single-quoted JSX attribute is decoded to a raw quote before rendering and breaks the tag. Write the quote as &apos; or use double quotes for the attribute.',
  },
  {
    pattern: /=\{[^}]*(?:&#x22;|&#x27;)[^}]*\}/,
    message:
      'HTML quote entity inside a JSX expression attribute is decoded to a raw quote before rendering and breaks the expression. Write the quote as \\u0022 (or \\u0027) inside the string.',
  },
  {
    pattern: /=\{[^}]*\\"[^}]*\}/,
    message:
      'Backslash-escaped quote (\\") inside a JSX expression attribute is stripped before rendering and breaks the expression. Write the quote as \\u0022 inside the string.',
  },
];

function checkHtmlEntitiesInJsxAttributes(content: string): LineFinding | null {
  const lines = content.split('\n');
  const proseLines = stripCodeContent(content).split('\n');

  for (let idx = 0; idx < proseLines.length; idx++) {
    const violation = FRONTEND_REWRITTEN_QUOTE_FORMS.find(({ pattern }) =>
      pattern.test(proseLines[idx]),
    );
    if (violation) {
      return {
        line: idx + 1,
        message: `${violation.message}\nSnippet: ${lines[idx].trim()}`,
      };
    }
  }

  return null;
}

/** Frontmatter written as code (`---js`) is read as empty, never run. Passing options also skips gray-matter's cache. */
const SAFE_FRONTMATTER_OPTIONS = { engines: { javascript: () => ({}) } };

function describeYamlError(error: unknown): { line?: number; column?: number; detail: string } {
  const { mark, reason } = error as { mark?: { line: number; column: number }; reason?: string };
  const detail = reason ?? getErrorMessage(error).split('\n')[0];
  return mark ? { line: mark.line + 1, column: mark.column + 1, detail } : { detail };
}

function findBodyStartLine(lines: string[]): number {
  return opensWithFrontmatter(lines) ? findFrontmatterClosingLine(lines) + 1 : 0;
}

function checkFrontmatter(
  content: string,
  filePath: string,
): { error: ValidationFinding | null; warnings: ValidationFinding[]; unclosed: boolean } {
  const warnings: ValidationFinding[] = [];
  const lines = content.split('\n');

  if (!opensWithFrontmatter(lines)) {
    return { error: null, warnings, unclosed: false };
  }

  const closingIdx = findFrontmatterClosingLine(lines);
  if (closingIdx === -1) {
    return {
      error: {
        severity: 'error',
        code: 'frontmatter_unclosed',
        file: filePath,
        line: 1,
        message:
          'Frontmatter not properly closed with ---. Add a closing --- after the frontmatter fields.',
      },
      warnings,
      unclosed: true,
    };
  }

  try {
    matter(content, SAFE_FRONTMATTER_OPTIONS);
  } catch (error) {
    const { line, column, detail } = describeYamlError(error);
    return {
      error: {
        severity: 'error',
        code: 'frontmatter_invalid_yaml',
        file: filePath,
        line,
        column,
        message: `Invalid frontmatter: ${detail}. Fix the YAML between the --- lines.`,
      },
      warnings,
      unclosed: false,
    };
  }

  for (let i = 1; i < closingIdx; i++) {
    if (lines[i].trim() === '') {
      warnings.push({
        severity: 'warning',
        code: 'frontmatter_blank_line',
        file: filePath,
        line: i + 1,
        message:
          'Blank line in frontmatter. Consider removing it to avoid potential YAML parsing issues.',
      });
      break;
    }
  }

  return { error: null, warnings, unclosed: false };
}

function checkUnescapedBraces(
  content: string,
  config: MdxConfig = DEFAULT_MDX_CONFIG,
): LineFinding | null {
  const lines = (config.math ? blankLatexMath(content) : content).split('\n');
  const startLine = findBodyStartLine(lines);

  let inCodeBlock = false;
  let codeBlockBackticks = 0;

  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    const backtickMatch = trimmed.match(/^(`{3,})/);
    if (backtickMatch) {
      const count = backtickMatch[1].length;
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeBlockBackticks = count;
      } else if (count >= codeBlockBackticks && trimmed === '`'.repeat(count)) {
        inCodeBlock = false;
        codeBlockBackticks = 0;
      }
      continue;
    }

    if (inCodeBlock) continue;

    const segments = line.split('`');
    for (let j = 0; j < segments.length; j += 2) {
      const varMatch = segments[j].match(/\{([A-Z_][A-Z0-9_]*)\}/);
      if (varMatch) {
        return {
          line: i + 1,
          message: `Unescaped curly braces with variable-like content: {${varMatch[1]}}. This will be interpreted as a JSX expression and cause an error. Wrap in backticks: \`{${varMatch[1]}}\``,
        };
      }
    }
  }

  return null;
}

function checkNestedCodeBlocks(content: string): LineFinding | null {
  const lines = content.split('\n');
  const codeBlockStack: { line: number; backtickCount: number }[] = [];
  const startLine = findBodyStartLine(lines);

  for (let i = startLine; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const backtickMatch = trimmed.match(/^(`{3,})/);
    if (backtickMatch) {
      const backtickCount = backtickMatch[1].length;
      const isClosingFence = trimmed === '`'.repeat(backtickCount);

      if (codeBlockStack.length > 0) {
        const topBlock = codeBlockStack[codeBlockStack.length - 1];
        if (backtickCount < topBlock.backtickCount) continue;

        if (isClosingFence) {
          codeBlockStack.pop();
        } else {
          return {
            line: i + 1,
            message: `Code fence with ${backtickCount} backticks and language identifier found inside a ${topBlock.backtickCount}-backtick code block (line ${topBlock.line}). To show code examples inside a code block, use more backticks for the outer block (e.g., ${'`'.repeat(backtickCount + 1)} for outer).`,
          };
        }
      } else {
        codeBlockStack.push({ line: i + 1, backtickCount });
      }
    }
  }

  if (codeBlockStack.length > 0) {
    const unclosed = codeBlockStack[0];
    return {
      line: unclosed.line,
      message: `Unclosed code block with ${unclosed.backtickCount} backticks was never closed.`,
    };
  }

  return null;
}

function collectImportedBindings(esmValue: string): string[] {
  const bindings: string[] = [];

  for (const line of esmValue.split('\n')) {
    const clause = line.match(/^\s*import\s+([\s\S]+?)\s+from\s+["']/);
    if (!clause) continue;

    const specifiers = clause[1];

    const defaultBinding = specifiers.match(/^\s*(\w+)\s*(?:,|$)/);
    if (defaultBinding) bindings.push(defaultBinding[1]);

    const namedBlock = specifiers.match(/\{([^}]*)\}/);
    if (namedBlock) {
      for (const entry of namedBlock[1].split(',')) {
        const local = entry.trim().split(/\s+as\s+/).pop()?.trim();
        if (local) bindings.push(local);
      }
    }
  }

  return bindings;
}

function collectImportSources(esmValue: string, baseLine: number): Array<{ source: string; line: number }> {
  const results: Array<{ source: string; line: number }> = [];
  const lines = esmValue.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const fromMatch = lines[i].match(/^\s*import\s+[\s\S]*?\s+from\s+["']([^"']+)["']/);
    if (fromMatch) {
      results.push({ source: fromMatch[1], line: baseLine + i });
      continue;
    }
    const bareMatch = lines[i].match(/^\s*import\s+["']([^"']+)["']/);
    if (bareMatch) {
      results.push({ source: bareMatch[1], line: baseLine + i });
    }
  }
  return results;
}

/** The import paths the site fills in: a file under `snippets/`, with its extension. */
const SNIPPET_IMPORT_RE = /^\/?(snippets\/.+)$/;
const LOCAL_IMPORT_RE = /^(?:\.{0,2}\/|snippets\/)/;

function checkSnippetImport(
  docsDir: string,
  filePath: string,
  source: string,
  line: number,
): ValidationFinding | null {
  if (!LOCAL_IMPORT_RE.test(source)) return null;
  const toFinding = (code: string, message: string): ValidationFinding => ({
    severity: 'error', code, file: filePath, line, message,
  });

  const snippetPath = SNIPPET_IMPORT_RE.exec(source)?.[1];
  if (!snippetPath) {
    return toFinding('unsupported_import', `The site can't import "${source}". Imports work from /snippets, like "/snippets/note.mdx".`);
  }
  if (statConfinedFile(docsDir, snippetPath)?.isFile()) return null;
  return toFinding('missing_snippet_import', `The imported file "${source}" does not exist. Write its path from the documentation root, with its extension.`);
}

/** Where the compiler says a problem is, inside its message: `(6:1-6:10)`. */
const MDX_POSITION_RE = /\s*\((\d+):(\d+)(?:-\d+:\d+)?\)/;

function describeMdxError(error: unknown): Pick<ValidationFinding, 'line' | 'column' | 'message'> {
  const message = getErrorMessage(error);
  // The report shows the position beside the file name, so the message drops it.
  const [, line, column] = MDX_POSITION_RE.exec(message) ?? [];
  if (line) return { line: Number(line), column: Number(column), message: message.replace(new RegExp(MDX_POSITION_RE, 'g'), '') };
  const position = error as { line?: number; column?: number };
  return { line: position.line, column: position.column, message };
}

/** Unsupported components, imports the site can't fill in and media kept in the repository. */
function checkPageBody(docsDir: string, filePath: string, content: string, config: MdxConfig): ValidationFinding[] {
  const findings: ValidationFinding[] = [];
  const ast = parsePageSource(blankOutFrontmatter(content), config);
  const importedComponentNames = new Set<string>();

  visit(ast, 'mdxjsEsm', (node: { value?: string; position?: { start?: { line?: number } } }) => {
    const value = node.value ?? '';
    for (const name of collectImportedBindings(value)) {
      importedComponentNames.add(name);
    }
    const baseLine = node.position?.start?.line ?? 1;
    for (const imp of collectImportSources(value, baseLine)) {
      const importFinding = checkSnippetImport(docsDir, filePath, imp.source, imp.line);
      if (importFinding) findings.push(importFinding);
    }
  });

  visit(ast, 'image', (node: { url?: string; position?: { start?: { line?: number } } }) => {
    if (typeof node.url === 'string') {
      const mediaFinding = checkPublishedMedia(node.url, { file: filePath, line: node.position?.start?.line });
      if (mediaFinding) findings.push(mediaFinding);
    }
  });

  const unsupportedSeen = new Set<string>();
  visit(
    ast,
    ['mdxJsxFlowElement', 'mdxJsxTextElement'],
    (node: {
      name?: string | null;
      attributes?: Array<{ type?: string; name?: string; value?: unknown }>;
      position?: { start?: { line?: number } };
    }) => {
      const name = node.name;
      if (!name) return;

      const line = node.position?.start?.line;

      if (MEDIA_JSX_TAGS.has(name) && Array.isArray(node.attributes)) {
        for (const attr of node.attributes) {
          if (
            attr.type === 'mdxJsxAttribute' &&
            attr.name &&
            MEDIA_ATTR_NAMES.has(attr.name) &&
            typeof attr.value === 'string'
          ) {
            const mediaFinding = checkPublishedMedia(attr.value, { file: filePath, line });
            if (mediaFinding) findings.push(mediaFinding);
          }
        }
      }

      if (name[0] === name[0].toLowerCase()) return;
      if (
        !ALLOWED_CUSTOM_COMPONENTS.has(name) &&
        !importedComponentNames.has(name) &&
        !unsupportedSeen.has(name)
      ) {
        unsupportedSeen.add(name);
        findings.push({
          severity: 'error',
          code: 'unsupported_component',
          file: filePath,
          line,
          message: `<${name}> is not a supported component. Remove it or replace it with a supported component like <Callout>, <Card>, <Tabs>, or <Steps>.`,
        });
      }
    },
  );
  return findings;
}

export async function validateMdxFile(
  docsDir: string,
  filePath: string,
  content: string,
  config: MdxConfig = DEFAULT_MDX_CONFIG,
): Promise<ValidationFinding[]> {
  const frontmatter = checkFrontmatter(content, filePath);
  const findings: ValidationFinding[] = [...frontmatter.warnings];
  if (frontmatter.error) findings.push(frontmatter.error);
  if (frontmatter.unclosed) return findings;

  const hasUnrenderedMath = !config.math && containsLatexMath(content);
  if (hasUnrenderedMath) {
    findings.push({ severity: 'warning', code: 'math_latex_off', file: filePath, message: MATH_OFF_HINT });
  }

  const lineProblems = {
    jsx_attribute_quote_entity: checkHtmlEntitiesInJsxAttributes(content),
    nested_code_block: checkNestedCodeBlocks(content),
    unescaped_braces: checkUnescapedBraces(content, config),
  };
  for (const [code, problem] of Object.entries(lineProblems)) {
    if (problem) findings.push({ severity: 'error', code, file: filePath, line: problem.line, message: problem.message });
  }

  try {
    findings.push(...checkPageBody(docsDir, filePath, content, config));
    await compileMdx(content, config);
  } catch (error) {
    const { message, ...position } = describeMdxError(error);
    findings.push({
      severity: 'error',
      code: 'mdx_syntax_error',
      file: filePath,
      ...position,
      message: hasUnrenderedMath ? `${message}\n${MATH_OFF_HINT}` : message,
    });
  }

  return findings;
}

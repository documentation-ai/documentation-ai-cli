// Ported from DocumentationAI-Backend/src/helpers/navigation/navigation.validator.ts.
import path from 'node:path';

import Ajv, { type ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';

import { canBeApiPage, type ApiPages } from '../helpers/api-pages.js';
import { getPageFileCandidates } from '../helpers/published-files.js';
import { isWebAddress } from '../utils/workspace-files.js';
import configSchema from './config.schema.json' with { type: 'json' };
import {
  ALLOWED_CHILD_KEYS,
  HIDDEN_KEY,
  ROOT_CONTAINER_KEYS,
  SPEC_KEYS,
  SPEC_NAMES,
  type DocumentationConfig,
  type NavKind,
  type NavNode,
  type ValidationIssue,
  type ValidationResult,
} from './navigation.types.js';
import {
  ConfigParseError,
  childContainerKeys,
  collectPaths,
  isObject,
  joinPointer,
  parseConfig,
  pointerSegments,
  toNavPath,
  walkHiddenPages,
  walkNav,
  type WalkContext,
} from './navigation.visitor.js';

/**
 * Checks documentation.json with the platform's rules, ported from DocumentationAI-Backend:
 *   1. syntax      — JSON.parse with line and column
 *   2. structure   — navigation grammar walk
 *   3. schema      — Ajv over everything except the navigation tree and hidden.pages
 *   4. semantics   — unique paths, initialRoute, page and spec files that exist
 */

/** What leaves a page out of the site or stops a publish. The platform publishes a site with any other issue, so those only warn. */
const ERROR_CODES = new Set([
  'invalid_json',
  'navigation_missing',
  'navigation_root_shape',
  'multiple_child_arrays',
  'child_not_allowed',
  'container_in_wrong_array',
  'page_in_wrong_array',
  'hidden_pages_shape',
  'unrecognised_node',
  'page_has_children',
  'nav_path_missing',
  'openapi_missing',
  'asyncapi_missing',
  'graphql_missing',
  'initial_route_missing',
]);

const AjvConstructor =
  (Ajv as unknown as { default?: typeof Ajv }).default ?? Ajv;
const applyFormats =
  (addFormats as unknown as { default?: typeof addFormats }).default ?? addFormats;

const ajv = new AjvConstructor({ allErrors: true, strict: false, allowUnionTypes: true });
applyFormats(ajv);
const validateSchema = ajv.compile(configSchema as object);
const validateFooterSchema = ajv.compile({
  $ref: `${(configSchema as { $id: string }).$id}#/$defs/footer`,
});

function knownKeys(): Record<NavKind, Set<string>> {
  const defs = (configSchema as { $defs: Record<string, unknown> }).$defs;
  const collect = (def: unknown, acc = new Set<string>()): Set<string> => {
    if (!def || typeof def !== 'object') return acc;
    const d = def as Record<string, unknown>;
    for (const k of Object.keys((d.properties as object) ?? {})) acc.add(k);
    for (const branch of [
      ...((d.oneOf as unknown[]) ?? []),
      ...((d.allOf as unknown[]) ?? []),
      ...((d.anyOf as unknown[]) ?? []),
    ]) {
      collect(branch, acc);
    }
    if (typeof d.$ref === 'string') {
      collect(defs[d.$ref.replace('#/$defs/', '')], acc);
    }
    return acc;
  };
  const page = collect(defs.page);
  return {
    page,
    link: page,
    group: collect(defs.group),
    tab: collect(defs.tab),
    dropdown: collect(defs.dropdown),
    menu: collect(defs.menu),
    version: collect(defs.version),
    product: collect(defs.product),
    language: collect(defs.language),
  };
}

const KNOWN_KEYS = knownKeys();
const HAS_SCHEME = /^[a-z][a-z0-9+-]*:/i;

export interface ValidateConfigOptions {
  /** Files relative to the documentation root; enables the "file exists" checks. */
  files?: Iterable<string>;
  /** The pages a publish makes from the specs. */
  apiPages?: ApiPages;
  /** Leaves out whether the spec files exist. */
  skipSpecs?: boolean;
}

export function validateConfig(
  input: string | DocumentationConfig,
  options: ValidateConfigOptions = {},
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  // 1. syntax
  let config: DocumentationConfig;
  try {
    config = typeof input === 'string' ? parseConfig(input) : input;
  } catch (err) {
    const parseErr = err instanceof ConfigParseError ? err : null;
    const message = parseErr ? parseErr.message : String(err);
    return {
      ok: false,
      errors: [
        {
          pointer: '',
          code: 'invalid_json',
          message,
          line: parseErr?.line,
          column: parseErr?.column,
        },
      ],
      warnings,
    };
  }

  // 2. structure
  validateStructure(config, errors, warnings);

  // 3. schema for everything outside the tree
  validateWithSchema(config, errors, warnings);

  // 4. semantics
  validateSemantics(config, options, errors, warnings);

  const isError = ({ code }: ValidationIssue) => ERROR_CODES.has(code);
  const blockingErrors = errors.filter(isError);
  return {
    ok: blockingErrors.length === 0,
    errors: blockingErrors,
    warnings: [...errors.filter((issue) => !isError(issue)), ...warnings],
  };
}

function validateStructure(
  config: DocumentationConfig,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  const nav = config.navigation;
  if (!nav || typeof nav !== 'object' || Array.isArray(nav)) {
    errors.push({
      pointer: '/navigation',
      code: 'navigation_missing',
      message:
        'navigation must be an object with one of: ' +
        ROOT_CONTAINER_KEYS.join(', '),
    });
    return;
  }

  const rootKeys = childContainerKeys(nav);
  if (rootKeys.length !== 1) {
    errors.push({
      pointer: '/navigation',
      code: 'navigation_root_shape',
      message:
        rootKeys.length === 0
          ? `navigation must contain exactly one of: ${ROOT_CONTAINER_KEYS.join(', ')}`
          : `navigation must contain exactly one container array; found ${rootKeys.join(', ')}`,
    });
  }

  for (const key of Object.keys(nav)) {
    if (!(ROOT_CONTAINER_KEYS as string[]).includes(key)) {
      warnings.push({
        pointer: joinPointer('navigation', key),
        code: 'unknown_key',
        message: `Unknown navigation key "${key}" is ignored by the site`,
      });
    }
  }

  walkNav(nav, (node, ctx) => validateEntry(node, ctx, errors, warnings));
  validateHiddenPages(config, errors, warnings);
}

function validateEntry(
  node: NavNode,
  ctx: WalkContext,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void | false {
  if (ctx.kind === null) {
    errors.push({
      pointer: ctx.pointer,
      code: 'unrecognised_node',
      message:
        'Not a navigation entry: pages need "title" plus "path" or "href"; containers need a name key (group, tab, dropdown, menu, version, product, language)',
    });
    return false;
  }

  if (ctx.kind === 'page' || ctx.kind === 'link') {
    validatePage(node, ctx.pointer, ctx.containerKey, errors);
  } else {
    validateContainer(node, ctx.kind, ctx.pointer, ctx.containerKey, errors);
  }

  const isOpenedAsPage = typeof node.path === 'string';
  for (const key of Object.keys(node)) {
    if (!KNOWN_KEYS[ctx.kind].has(key) && !(isOpenedAsPage && KNOWN_KEYS.page.has(key))) {
      warnings.push({
        pointer: joinPointer(...pointerSegments(ctx.pointer), key),
        code: 'unknown_key',
        message: `Unknown key "${key}" on this ${ctx.kind} is ignored by the site`,
      });
    }
  }

  if (ctx.kind === 'language' && node.footer !== undefined) {
    validateLanguageFooter(node.footer, ctx.pointer, errors, warnings);
  }
}

function validateHiddenPages(
  config: DocumentationConfig,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  const { hidden } = config;
  if (hidden === undefined) return;
  if (!isObject(hidden)) {
    errors.push({
      pointer: joinPointer(HIDDEN_KEY),
      code: 'hidden_pages_shape',
      message: `"${HIDDEN_KEY}" must be an object`,
    });
    return;
  }
  const items = hidden.pages;
  if (items === undefined) return;
  if (!Array.isArray(items)) {
    errors.push({
      pointer: joinPointer(HIDDEN_KEY, 'pages'),
      code: 'hidden_pages_shape',
      message: `"${HIDDEN_KEY}.pages" must be a list of pages`,
    });
    return;
  }

  walkHiddenPages(config, (node, ctx) => {
    if (ctx.kind !== 'page' || typeof node.path !== 'string') {
      errors.push({
        pointer: ctx.pointer,
        code: 'hidden_pages_shape',
        message: `"${HIDDEN_KEY}.pages" holds pages only: each entry needs "title" and "path"`,
      });
      return false;
    }
    return validateEntry(node, ctx, errors, warnings);
  });
}

function validateLanguageFooter(
  footer: unknown,
  languagePointer: string,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  if (validateFooterSchema(footer) || !validateFooterSchema.errors) return;
  const footerPointer = joinPointer(...pointerSegments(languagePointer), 'footer');
  for (const err of validateFooterSchema.errors) {
    if (err.keyword === 'oneOf' || err.keyword === 'anyOf' || err.keyword === 'if') {
      continue;
    }
    const issue = toIssue(err);
    (issue.code === 'unknown_key' ? warnings : errors).push({
      ...issue,
      pointer: `${footerPointer}${issue.pointer}`,
    });
  }
}

function validatePage(
  node: NavNode,
  pointer: string,
  containerKey: string,
  errors: ValidationIssue[],
): void {
  if (containerKey !== 'pages') {
    errors.push({
      pointer,
      code: 'page_in_wrong_array',
      message: `A page can only appear in a "pages" array, not in "${containerKey}"`,
    });
  }
  if (typeof node.title !== 'string' || !node.title.trim()) {
    errors.push({
      pointer: joinPointer(...pointerSegments(pointer), 'title'),
      code: 'title_required',
      message: 'Page title must be a non-empty string',
    });
  }
  const hasPath = typeof node.path === 'string';
  const hasHref = typeof node.href === 'string';
  if (hasPath === hasHref) {
    errors.push({
      pointer,
      code: 'path_or_href',
      message: hasPath
        ? 'A page has either "path" (local file) or "href" (external link), not both'
        : 'A page needs "path" (local file) or "href" (external link)',
    });
  }
  if (hasPath) {
    const navPath = node.path as string;
    if (/\.mdx?$/i.test(navPath)) {
      errors.push({
        pointer: joinPointer(...pointerSegments(pointer), 'path'),
        code: 'path_has_extension',
        message: `Navigation paths omit the file extension: use "${toNavPath(navPath)}"`,
      });
    }
    if (navPath.startsWith('/') || navPath.includes('..')) {
      errors.push({
        pointer: joinPointer(...pointerSegments(pointer), 'path'),
        code: 'path_invalid',
        message:
          'Navigation paths are relative to the documentation root, without a leading slash or ".."',
      });
    }
  }
  if (childContainerKeys(node).length > 0) {
    errors.push({
      pointer,
      code: 'page_has_children',
      message: 'A page cannot contain child entries; use a group',
    });
  }
}

function validateContainer(
  node: NavNode,
  kind: Exclude<NavKind, 'page' | 'link'>,
  pointer: string,
  containerKey: string,
  errors: ValidationIssue[],
): void {
  const nameKey = kind;
  const expectedArray = kind === 'group' ? ['groups', 'pages'] : [`${kind}s`];
  if (!expectedArray.includes(containerKey)) {
    errors.push({
      pointer,
      code: 'container_in_wrong_array',
      message: `A ${kind} belongs in a "${expectedArray.join('" or "')}" array, not in "${containerKey}"`,
    });
  }
  if (typeof node[nameKey] !== 'string' || !(node[nameKey] as string).trim()) {
    errors.push({
      pointer: joinPointer(...pointerSegments(pointer), nameKey),
      code: 'name_required',
      message: `"${nameKey}" must be a non-empty string`,
    });
  }

  const children = childContainerKeys(node);
  const allowed = ALLOWED_CHILD_KEYS[kind];
  const hasHref = typeof node.href === 'string';
  const hasSpec = kind === 'group' && SPEC_KEYS.some((key) => typeof node[key] === 'string');

  if (children.length > 1) {
    errors.push({
      pointer,
      code: 'multiple_child_arrays',
      message: `A ${kind} holds exactly one child array; found ${children.join(', ')}`,
    });
  } else if (children.length === 0 && !hasHref && !hasSpec) {
    errors.push({
      pointer,
      code: 'empty_container',
      message:
        kind === 'group'
          ? `A group needs "pages" or one of ${SPEC_KEYS.map((key) => `"${key}"`).join(', ')}`
          : `A ${kind} needs one of: ${allowed.join(', ')}${['tab', 'dropdown', 'menu'].includes(kind) ? ', or href' : ''}`,
    });
  }
  for (const child of children) {
    if (!allowed.includes(child)) {
      errors.push({
        pointer: joinPointer(...pointerSegments(pointer), child),
        code: 'child_not_allowed',
        message: `A ${kind} cannot contain "${child}"; allowed: ${allowed.join(', ')}`,
      });
    }
  }
  if (typeof node.path === 'string' && /\.mdx?$/i.test(node.path)) {
    errors.push({
      pointer: joinPointer(...pointerSegments(pointer), 'path'),
      code: 'path_has_extension',
      message: `Navigation paths omit the file extension: use "${toNavPath(node.path)}"`,
    });
  }
}

function validateWithSchema(
  config: DocumentationConfig,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  const { navigation: _navigation, hidden, ...rest } = config;
  const ok = validateSchema({
    ...rest,
    ...(isObject(hidden) ? { hidden: { ...hidden, pages: [] } } : {}),
    navigation: { pages: [{ title: 'x', path: 'x' }] },
  });
  if (ok || !validateSchema.errors) return;

  const seen = new Set<string>();
  for (const err of validateSchema.errors) {
    if (err.instancePath.startsWith('/navigation')) continue;
    if (err.keyword === 'oneOf' || err.keyword === 'anyOf' || err.keyword === 'if') {
      continue;
    }
    const issue = toIssue(err);
    const key = `${issue.code}:${issue.pointer}:${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    (issue.code === 'unknown_key' ? warnings : errors).push(issue);
  }
}

function toIssue(err: ErrorObject): ValidationIssue {
  if (err.keyword === 'additionalProperties') {
    const prop = (err.params as { additionalProperty: string }).additionalProperty;
    return {
      pointer: `${err.instancePath}/${prop}`,
      code: 'unknown_key',
      message: `Unknown key "${prop}" is ignored by the site`,
    };
  }
  if (err.keyword === 'required') {
    const prop = (err.params as { missingProperty: string }).missingProperty;
    return {
      pointer: `${err.instancePath}/${prop}`,
      code: 'required',
      message: `"${prop}" is required`,
    };
  }
  const name = `"${pointerSegments(err.instancePath).join('.') || 'documentation.json'}"`;
  if (err.keyword === 'enum') {
    const allowed = (err.params as { allowedValues: unknown[] }).allowedValues;
    return {
      pointer: err.instancePath,
      code: 'invalid_value',
      message: `${name} must be one of: ${allowed.map(String).join(', ')}`,
    };
  }
  return {
    pointer: err.instancePath || '',
    code: `schema_${err.keyword}`,
    message: `${name} ${err.message ?? 'is not valid'}`,
  };
}

function validateSemantics(
  config: DocumentationConfig,
  options: ValidateConfigOptions,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  // Duplicate paths within navigation and within hidden.pages
  const findDuplicatePaths = () => {
    const seen = new Map<string, string>();
    return (node: NavNode, ctx: WalkContext) => {
      if (ctx.kind !== 'page' || typeof node.path !== 'string') return;
      const navPath = toNavPath(node.path);
      const first = seen.get(navPath);
      if (first) {
        errors.push({
          pointer: ctx.pointer,
          code: 'duplicate_path',
          message: `Path "${navPath}" already appears at ${first}`,
        });
      } else {
        seen.set(navPath, ctx.pointer);
      }
    };
  };
  walkNav(config.navigation, findDuplicatePaths());
  walkHiddenPages(config, findDuplicatePaths());

  const files = options.files
    ? new Set([...options.files].map((f) => f.replace(/^\/+/, '')))
    : null;

  const { apiPages } = options;
  const isMaybeApiPage = (navPath: string) => apiPages !== undefined && canBeApiPage(apiPages, navPath);

  if (files) {
    const exists = (navPath: string) =>
      isMaybeApiPage(navPath) || getPageFileCandidates(navPath).some((candidate) => files.has(candidate));

    const checkFilesExist = (node: NavNode, ctx: WalkContext) => {
      if (ctx.kind === null) return;
      if (typeof node.path === 'string') {
        const navPath = toNavPath(node.path);
        if (!exists(navPath)) {
          errors.push({
            pointer: joinPointer(...pointerSegments(ctx.pointer), 'path'),
            code: 'nav_path_missing',
            message: `The page "${navPath}" has no file. Create ${navPath}.mdx, or remove it from the navigation.`,
          });
        }
      }

      if (options.skipSpecs || ctx.kind !== 'group') return;
      for (const key of SPEC_KEYS) {
        const ref = node[key];
        if (typeof ref !== 'string' || isWebAddress(ref)) continue;
        const spec = path.posix.normalize(ref.replace(/^\/+/, ''));
        if (!files.has(spec)) {
          errors.push({
            pointer: joinPointer(...pointerSegments(ctx.pointer), key),
            code: `${key}_missing`,
            message: `The ${SPEC_NAMES[key]} "${spec}" does not exist.`,
          });
        }
      }
    };

    walkNav(config.navigation, checkFilesExist);
    walkHiddenPages(config, checkFilesExist);
  }

  const paths = collectPaths(config);
  const isMissing = (navPath: string) => paths.size > 0 && !paths.has(navPath) && !isMaybeApiPage(navPath);
  if (typeof config.initialRoute === 'string' && isMissing(toNavPath(config.initialRoute))) {
    errors.push({
      pointer: '/initialRoute',
      code: 'initial_route_missing',
      message: `initialRoute "${config.initialRoute}" is not a page in the navigation.`,
    });
  }

  warnRedirectProblems(config, isMissing, warnings);
  warnInvalidFooterSocialUrls(config, warnings);
}

const REDIRECT_PATTERN = /:[a-z_]|\*/i;
const isWildcardSegment = (segment: string) => /^:[^*]+\*$/.test(segment);
const hasMoreThanOneWildcard = (source: string) =>
  source.indexOf('*') !== source.lastIndexOf('*');

function getUnmatchableSourceReason(source: string): string | null {
  if (hasMoreThanOneWildcard(source)) {
    return 'Use one * at most. The site skips a source with more.';
  }
  if (/[?#]/.test(source)) {
    return 'Leave out ? and #. A source matches the path only.';
  }
  const hasMisplacedWildcard = source
    .split('/')
    .some(
      (segment) =>
        segment.startsWith(':') && segment.includes('*') && !isWildcardSegment(segment),
    );
  return hasMisplacedWildcard ? 'Write a wildcard as :name*, with the * last.' : null;
}

function warnRedirectProblems(
  config: DocumentationConfig,
  isMissing: (navPath: string) => boolean,
  warnings: ValidationIssue[],
): void {
  if (!Array.isArray(config.redirects)) return;
  config.redirects.forEach((redirect, index) => {
    if (
      !redirect ||
      typeof redirect.source !== 'string' ||
      typeof redirect.destination !== 'string'
    ) {
      return;
    }
    const { source, destination } = redirect;
    const destinationPath = destination.split(/[?#]/)[0];

    if (
      destination.startsWith('/') &&
      !destination.startsWith('//') &&
      !REDIRECT_PATTERN.test(destinationPath)
    ) {
      const target = toNavPath(destinationPath);
      if (target && isMissing(target)) {
        warnings.push({
          pointer: joinPointer('redirects', index, 'destination'),
          code: 'redirect_target_missing',
          message: `Redirect destination "${destination}" is not a navigation path`,
        });
      }
    }

    const unmatchableSourceReason = getUnmatchableSourceReason(source);
    if (unmatchableSourceReason) {
      warnings.push({
        pointer: joinPointer('redirects', index, 'source'),
        code: 'redirect_source_never_matches',
        message: `Redirect source "${source}" can never match. ${unmatchableSourceReason}`,
      });
    }
  });
}

function warnInvalidFooterSocialUrls(
  config: DocumentationConfig,
  warnings: ValidationIssue[],
): void {
  const socialLists: [unknown, string[]][] = [];
  if (isObject(config.footer)) {
    socialLists.push([config.footer.socials, ['footer', 'socials']]);
  }
  walkNav(config.navigation, (node, ctx) => {
    if (ctx.kind === 'language' && isObject(node.footer)) {
      socialLists.push([
        node.footer.socials,
        [...pointerSegments(ctx.pointer), 'footer', 'socials'],
      ]);
    }
  });
  for (const [socials, segments] of socialLists) {
    if (!isObject(socials)) continue;
    for (const [platform, url] of Object.entries(socials)) {
      if (typeof url === 'string' && !isValidSocialUrl(url)) {
        warnings.push({
          pointer: joinPointer(...segments, platform),
          code: 'footer_social_url_invalid',
          message: `"${url}" is not a link the site can open. Write the full profile URL, like https://github.com/acme`,
        });
      }
    }
  }
}

function isValidSocialUrl(url: string): boolean {
  const value = url.trim();
  if (!value || value.startsWith('/') || value.startsWith('#')) return true;
  let parsed: URL;
  try {
    parsed = new URL(HAS_SCHEME.test(value) ? value : `https://${value}`);
  } catch {
    return false;
  }
  if (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') {
    return parsed.pathname !== '';
  }
  const hostLabels = parsed.hostname.split('.').filter(Boolean);
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    hostLabels.length > 1
  );
}

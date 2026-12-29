// Ported from DocumentationAI-Backend/src/helpers/navigation/navigation.visitor.ts.
import { getErrorMessage } from '../utils/errors.js';
import {
  CONTAINER_NAME_KEYS,
  HIDDEN_KEY,
  NAV_CONTAINER_KEYS,
  type DocumentationConfig,
  type FlatNavEntry,
  type NavContainerKey,
  type NavKind,
  type NavNode,
  type NavPointer,
} from './navigation.types.js';

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Repository file path -> navigation path. `docs/guide.mdx` becomes `docs/guide`. */
export function toNavPath(path: string): string {
  return path.replace(/^\/+/, '').replace(/\.mdx?$/i, '');
}

export class ConfigParseError extends Error {
  constructor(
    message: string,
    public readonly line?: number,
    public readonly column?: number,
  ) {
    super(message);
    this.name = 'ConfigParseError';
  }
}

function positionToLineColumn(
  text: string,
  position: number,
): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(position, text.length));
  const before = text.slice(0, clamped);
  const line = before.split('\n').length;
  const column = clamped - before.lastIndexOf('\n');
  return { line, column };
}

const JSON_ERROR_LOCATION_RE = / in JSON at position (\d+)(?: \(line \d+ column \d+\))?/;
/** Node quotes the text around some errors instead of giving their position: `, ..."before}after"... is not valid JSON`. */
const JSON_ERROR_EXCERPT_RE = /, (\.\.\.)?"([\s\S]*)"(?:\.\.\.)? is not valid JSON$/;
const JSON_EXCERPT_LEAD = 10;

function findJsonErrorPosition(message: string, text: string): number | null {
  const location = JSON_ERROR_LOCATION_RE.exec(message);
  if (location) return Number(location[1]);
  if (message.startsWith('Unexpected end')) return text.length;
  const excerpt = JSON_ERROR_EXCERPT_RE.exec(message);
  const excerptStart = excerpt?.[1] ? text.indexOf(excerpt[2]) : -1;
  return excerptStart === -1 ? null : excerptStart + JSON_EXCERPT_LEAD;
}

/** Reads documentation.json; the error of a broken one says where the problem is when Node does. */
export function parseConfig(text: string): DocumentationConfig {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ConfigParseError('documentation.json must be a JSON object', 1, 1);
    }
    return parsed as DocumentationConfig;
  } catch (err) {
    if (err instanceof ConfigParseError) throw err;
    const position = findJsonErrorPosition(getErrorMessage(err), text);
    const reason = getErrorMessage(err).replace(JSON_ERROR_LOCATION_RE, '').replace(JSON_ERROR_EXCERPT_RE, '');
    if (position === null) throw new ConfigParseError(`Invalid JSON: ${reason}`);
    const { line, column } = positionToLineColumn(text, position);
    throw new ConfigParseError(`Invalid JSON: ${reason}`, line, column);
  }
}

function classifyNode(node: unknown): NavKind | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  const record = node as NavNode;
  for (const [containerKey, nameKey] of Object.entries(CONTAINER_NAME_KEYS)) {
    if (typeof record[nameKey] === 'string') {
      return containerKey === 'groups' ? 'group' : (nameKey as NavKind);
    }
  }
  if (typeof record.title === 'string') {
    return typeof record.href === 'string' && typeof record.path !== 'string'
      ? 'link'
      : 'page';
  }
  return null;
}

export function displayTitle(node: NavNode, kind: NavKind): string {
  if (kind === 'page' || kind === 'link') return String(node.title ?? '');
  return String(node[kind] ?? '');
}

export function childContainerKeys(node: NavNode): NavContainerKey[] {
  return NAV_CONTAINER_KEYS.filter((key) => Array.isArray(node[key]));
}

function escapePointerSegment(segment: string | number): string {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

export function pointerSegments(pointer: NavPointer): string[] {
  if (pointer === '' || pointer === '/') return [];
  if (!pointer.startsWith('/')) {
    throw new Error(`Invalid JSON pointer "${pointer}": must start with "/"`);
  }
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function joinPointer(...segments: Array<string | number>): NavPointer {
  return segments.map((s) => `/${escapePointerSegment(s)}`).join('');
}

export interface WalkContext {
  pointer: NavPointer;
  kind: NavKind | null;
  depth: number;
  containerKey: NavContainerKey;
  index: number;
  parents: FlatNavEntry['parents'];
}

type NavVisit = (node: NavNode, ctx: WalkContext) => void | false;

function walkEntry(
  entry: unknown,
  ctx: Omit<WalkContext, 'kind'>,
  visit: NavVisit,
): void {
  const kind = classifyNode(entry);
  const node = isObject(entry) ? entry : {};
  if (visit(node, { ...ctx, kind }) === false || kind === null) return;
  walkChildren(
    node,
    ctx.pointer,
    ctx.depth + 1,
    [...ctx.parents, { kind, title: displayTitle(node, kind), pointer: ctx.pointer }],
    visit,
  );
}

function walkChildren(
  node: NavNode,
  pointer: NavPointer,
  depth: number,
  parents: FlatNavEntry['parents'],
  visit: NavVisit,
): void {
  for (const containerKey of childContainerKeys(node)) {
    (node[containerKey] as unknown[]).forEach((child, index) => {
      const childPointer = joinPointer(...pointerSegments(pointer), containerKey, index);
      walkEntry(child, { pointer: childPointer, depth, containerKey, index, parents }, visit);
    });
  }
}

export function walkNav(navigation: NavNode | undefined, visit: NavVisit): void {
  if (isObject(navigation)) walkChildren(navigation, '/navigation', 0, [], visit);
}

export function walkHiddenPages(config: DocumentationConfig, visit: NavVisit): void {
  const items = config.hidden?.pages;
  if (!Array.isArray(items)) return;
  items.forEach((item, index) =>
    walkEntry(
      item,
      {
        pointer: joinPointer(HIDDEN_KEY, 'pages', index),
        depth: 0,
        containerKey: 'pages',
        index,
        parents: [],
      },
      visit,
    ),
  );
}

export function walkSiteEntries(config: DocumentationConfig, visit: NavVisit): void {
  walkNav(config.navigation, visit);
  walkHiddenPages(config, visit);
}

export function collectPaths(config: DocumentationConfig): Set<string> {
  const paths = new Set<string>();
  walkSiteEntries(config, (node) => {
    if (typeof node.path === 'string' && node.path) {
      paths.add(toNavPath(node.path));
    }
  });
  return paths;
}

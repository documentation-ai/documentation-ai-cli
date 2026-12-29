/**
 * Shared vocabulary for documentation.json navigation.
 * Ported from DocumentationAI-Backend/src/helpers/navigation/navigation.types.ts.
 */

export const NAV_CONTAINER_KEYS = [
  'pages',
  'groups',
  'tabs',
  'versions',
  'products',
  'dropdowns',
  'languages',
  'menus',
] as const;

export type NavContainerKey = (typeof NAV_CONTAINER_KEYS)[number];

export const CONTAINER_NAME_KEYS: Record<Exclude<NavContainerKey, 'pages'>, string> = {
  groups: 'group',
  tabs: 'tab',
  versions: 'version',
  products: 'product',
  dropdowns: 'dropdown',
  languages: 'language',
  menus: 'menu',
};

export type NavKind =
  | 'page'
  | 'link'
  | 'group'
  | 'tab'
  | 'dropdown'
  | 'menu'
  | 'version'
  | 'product'
  | 'language';

export const ALLOWED_CHILD_KEYS: Record<Exclude<NavKind, 'page' | 'link'>, NavContainerKey[]> = {
  product: ['versions', 'languages', 'tabs', 'dropdowns', 'menus', 'groups', 'pages'],
  version: ['languages', 'tabs', 'dropdowns', 'menus', 'groups', 'pages'],
  language: ['tabs', 'dropdowns', 'menus', 'groups', 'pages'],
  tab: ['dropdowns', 'menus', 'groups', 'pages'],
  dropdown: ['tabs', 'dropdowns', 'menus', 'groups', 'pages'],
  menu: ['groups', 'pages'],
  group: ['pages'],
};

export const ROOT_CONTAINER_KEYS: NavContainerKey[] = [
  'products',
  'versions',
  'languages',
  'tabs',
  'dropdowns',
  'menus',
  'groups',
  'pages',
];

export const HIDDEN_KEY = 'hidden';

export const SPEC_KEYS = ['openapi', 'asyncapi', 'graphql'] as const;

export type SpecKey = (typeof SPEC_KEYS)[number];

export const SPEC_NAMES: Record<SpecKey, string> = {
  openapi: 'OpenAPI spec',
  asyncapi: 'AsyncAPI spec',
  graphql: 'GraphQL schema',
};

export type NavPointer = string;

export type NavNode = Record<string, unknown>;

export interface DocumentationConfig {
  name: string;
  navigation: NavNode;
  initialRoute?: string;
  redirects?: Array<{ source: string; destination: string; statusCode?: number }>;
  icons?: { library?: string };
  math?: { latex?: boolean };
  hidden?: { pages?: unknown };
  [key: string]: unknown;
}

export interface FlatNavEntry {
  pointer: NavPointer;
  kind: NavKind;
  title: string;
  path?: string;
  href?: string;
  depth: number;
  parents: Array<{ kind: NavKind; title: string; pointer: NavPointer }>;
  containerKey: NavContainerKey;
  index: number;
}

export interface ValidationIssue {
  pointer: NavPointer;
  code: string;
  message: string;
  line?: number;
  column?: number;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

// Ported from DocumentationAI-Backend/src/services/lint/defaultConfig.ts.
/**
 * What a documentation is linted with when it has no `.vale.ini` of its own.
 *
 * Vale's built-in style and nothing else. Spelling is a warning, because one
 * unknown product name must not stop a deployment, and `Vale.Terms` is off,
 * because it holds every accepted word to its exact casing.
 */

/** The vocabulary a documentation adds its own words to, under its styles folder. */
export const DEFAULT_VOCABULARY_NAME = 'DocumentationAI';

/** Where Vale looks for that vocabulary, below a styles folder. */
export const DEFAULT_VOCABULARY_PATH_SEGMENTS = ['config', 'vocabularies', DEFAULT_VOCABULARY_NAME];

/** The styles folder of a documentation with no `.vale.ini`. */
export const PROJECT_STYLES_DIRECTORY = '.vale/styles';

/** Where a documentation with no `.vale.ini` keeps the words it accepts and rejects. */
export const PROJECT_VOCABULARY_DIRECTORY = [PROJECT_STYLES_DIRECTORY, ...DEFAULT_VOCABULARY_PATH_SEGMENTS].join('/');

export function defaultValeConfig(stylesPath: string): string {
  return [
    `StylesPath = ${stylesPath}`,
    'MinAlertLevel = suggestion',
    `Vocab = ${DEFAULT_VOCABULARY_NAME}`,
    '',
    '[*.{md,mdx}]',
    'BasedOnStyles = Vale',
    'Vale.Spelling = warning',
    'Vale.Terms = NO',
    '',
  ].join('\n');
}

/**
 * Words technical documentation uses that an English dictionary does not know.
 * One entry per line; an entry is a pattern, so a dot is escaped.
 */
export const DEFAULT_ACCEPTED_WORDS = [
  // Documentation.AI
  'Documentation\\.AI',
  'frontmatter',
  'llms\\.txt',
  // Formats and languages
  'MDX',
  'JSX',
  'TSX',
  'YAML',
  'TOML',
  'OpenAPI',
  'AsyncAPI',
  'GraphQL',
  'gRPC',
  'WebSocket',
  'WebSockets',
  'JavaScript',
  'TypeScript',
  'Golang',
  'Kotlin',
  // Platforms and tools
  'GitHub',
  'GitLab',
  'Bitbucket',
  'npm',
  'pnpm',
  'Node\\.js',
  'Deno',
  'Vite',
  'Webpack',
  'ESLint',
  'Kubernetes',
  'Terraform',
  'PostgreSQL',
  'MongoDB',
  'Redis',
  'Elasticsearch',
  'Vercel',
  'Netlify',
  'Cloudflare',
  'macOS',
  // Everyday technical words
  'API',
  'APIs',
  'SDK',
  'SDKs',
  'CLI',
  'OAuth',
  'SSO',
  'SAML',
  'JWT',
  'JWTs',
  'CORS',
  'CSRF',
  'CDN',
  'DNS',
  'CNAME',
  'URL',
  'URLs',
  'URI',
  'UUID',
  'webhook',
  'webhooks',
  'middleware',
  'backend',
  'frontend',
  'localhost',
  'repo',
  'repos',
  'config',
  'configs',
  'env',
  'async',
  'boolean',
  'enum',
  'enums',
  'params',
  'stdin',
  'stdout',
  'stderr',
  'changelog',
  'changelogs',
  'onboarding',
  'navbar',
  'sidebar',
  'tooltip',
  'tooltips',
  'dropdown',
  'dropdowns',
  'favicon',
  'sitemap',
  'subdomain',
  'subdomains',
  'subpath',
  'autocomplete',
  'codebase',
  'namespace',
  'namespaces',
  'runtime',
  'runtimes',
  'plugin',
  'plugins',
  'analytics',
];

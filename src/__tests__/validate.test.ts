import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  runValidateCommand,
  type ValidateCommandOptions,
} from '../commands/validate.js';
import { EXIT_ERROR, EXIT_FINDINGS, EXIT_OK } from '../utils/exit-codes.js';
import type { ValidateResult } from '../validate/validate.types.js';
import { isPreviewBuilt, usePackagedPreview } from './packaged-preview.js';

usePackagedPreview();

const tempDirs: string[] = [];

function createWorkspace(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dai-validate-'));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  return dir;
}

function createOutsideFile(name: string, content: string): string {
  const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'dai-outside-'));
  tempDirs.push(outsideDir);
  const absPath = path.join(outsideDir, name);
  writeFileSync(absPath, content, 'utf8');
  return absPath;
}

async function runJson(
  dir: string | undefined,
  options: Omit<ValidateCommandOptions, 'json' | 'log' | 'error'> = {},
): Promise<{ code: number; result: ValidateResult | null; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runValidateCommand(dir, {
    ...options,
    json: true,
    log: (msg) => stdout.push(msg),
    error: (msg) => stderr.push(msg),
  });
  const result = stdout.length > 0 ? (JSON.parse(stdout.join('\n')) as ValidateResult) : null;
  return { code, result, stderr };
}

function baseConfig(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      name: 'Test Docs',
      initialRoute: 'intro',
      navigation: {
        tabs: [
          {
            tab: 'Guides',
            groups: [
              {
                group: 'Getting Started',
                pages: [{ title: 'Intro', path: 'intro' }],
              },
            ],
          },
        ],
      },
      ...overrides,
    },
    null,
    2,
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('dai validate', () => {
  it('passes for a valid workspace and returns expected JSON shape', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig(),
      'intro.mdx': '---\ntitle: Intro\n---\n\n# Hello\n\n<Callout>Welcome</Callout>\n',
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_OK);
    expect(result).toMatchObject({
      ok: true,
      errors: [],
      warnings: [],
      summary: {
        filesChecked: 2,
        specsChecked: 0,
        errorCount: 0,
        warningCount: 0,
      },
    });
    expect(result?.directory).toBe(realpathSync(dir));
  });

  it('reports invalid documentation.json syntax with line/column', async () => {
    const dir = createWorkspace({
      'documentation.json': '{\n  "name": "Bad",\n  "navigation": {\n}',
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_FINDINGS);
    expect(result?.ok).toBe(false);
    expect(result?.errors[0]?.code).toBe('invalid_json');
    expect(result?.errors[0]?.file).toBe('documentation.json');
  });

  it('reports schema errors and unknown keys as warnings', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        theme: 'nonexistent-theme',
        customUnknownField: true,
      }),
      'intro.mdx': '# Intro\n',
    });

    const { code, result } = await runJson(dir);
    // A publish goes through with both, so neither fails the check.
    expect(code).toBe(EXIT_OK);
    expect(result?.errors).toEqual([]);
    expect(result?.warnings.some((w) => w.pointer === '/theme' && w.line !== undefined)).toBe(true);
    expect(result?.warnings.some((w) => w.code === 'unknown_key' && w.pointer === '/customUnknownField')).toBe(true);
  });

  it('reports invalid navigation structure, duplicate paths, missing page, and initialRoute', async () => {
    const badNavDir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'Bad Nav',
        navigation: {
          groups: [
            {
              group: 'One',
              pages: [{ title: 'With Ext', path: 'intro.mdx' }],
            },
          ],
          tabs: [],
        },
      }),
      'intro.mdx': '# Intro\n',
    });
    const badNav = await runJson(badNavDir);
    expect(badNav.code).toBe(EXIT_FINDINGS);
    expect([...(badNav.result?.errors ?? []), ...(badNav.result?.warnings ?? [])].map((e) => e.code)).toEqual(
      expect.arrayContaining(['navigation_root_shape', 'path_has_extension']),
    );

    const missingPageDir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'Missing Page',
        initialRoute: 'nonexistent',
        navigation: {
          pages: [
            { title: 'Intro', path: 'intro' },
            { title: 'Missing', path: 'missing-page' },
            { title: 'Dup', path: 'intro' },
          ],
        },
      }),
      'intro.mdx': '# Intro\n',
    });
    const missingPage = await runJson(missingPageDir);
    expect(missingPage.code).toBe(EXIT_FINDINGS);
    expect(missingPage.result?.errors.some((e) => e.code === 'nav_path_missing')).toBe(true);
    expect(missingPage.result?.warnings.some((e) => e.code === 'duplicate_path')).toBe(true);
    expect(missingPage.result?.errors.some((e) => e.code === 'initial_route_missing')).toBe(true);
  });

  it('validates customCss/scripts confinement and skips external URLs', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        customCss: [
          { src: 'styles/ok.css' },
          { src: 'https://cdn.example.com/theme.css' },
          { src: 'styles/missing.css' },
          { src: '../escape.css' },
        ],
        scripts: ['scripts/missing.js'],
      }),
      'intro.mdx': '# Intro\n',
      'styles/ok.css': 'body { color: black; }\n',
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_FINDINGS);
    const codes = new Set(result?.errors.map((e) => e.code));
    expect(codes.has('custom_css_missing')).toBe(true);
    expect(codes.has('custom_css_invalid_path')).toBe(true);
    expect(codes.has('script_missing')).toBe(true);
    expect(result?.errors.some((e) => e.message.includes('cdn.example.com'))).toBe(false);
  });

  it('validates MDX issues, snippets, unsupported components, and math.latex warning', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        navigation: {
          pages: [
            { title: 'Bad MDX', path: 'bad' },
            { title: 'Good Import', path: 'good' },
            { title: 'Math Page', path: 'math' },
          ],
        },
      }),
      'snippets/Widget.mdx': '<div>Widget</div>\n',
      'good.mdx': "import Widget from '/snippets/Widget.mdx'\n\n# Good\n\n<Widget />\n",
      'math.mdx': '# Math\n\nInline formula: $\\frac{a}{b}$ ok.\n',
      'bad.mdx': [
        '---',
        'title: Bad',
        '',
        'description: test',
        '---',
        "import Missing from '/snippets/DoesNotExist.mdx'",
        "import Escape from '../outside.mdx'",
        '',
        '<Callout title="a &#x22; b">x</Callout>',
        'Use {API_KEY} here',
        '<UnknownWidget />',
        '```js',
        'const x = 1;',
        '```js',
        'nested',
        '```',
      ].join('\n'),
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_FINDINGS);

    const errCodes = new Set(result?.errors.map((e) => e.code));
    expect(errCodes.has('missing_snippet_import')).toBe(true);
    expect(errCodes.has('unsupported_import')).toBe(true);
    expect(errCodes.has('jsx_attribute_quote_entity')).toBe(true);
    expect(errCodes.has('unescaped_braces')).toBe(true);
    expect(errCodes.has('unsupported_component')).toBe(true);
    expect(errCodes.has('nested_code_block')).toBe(true);

    // Imported valid snippet component must NOT be flagged
    expect(result?.errors.some((e) => e.file === 'good.mdx')).toBe(false);

    // Warnings for blank line in frontmatter and math.latex off
    const warnCodes = new Set(result?.warnings.map((w) => w.code));
    expect(warnCodes.has('frontmatter_blank_line')).toBe(true);
    expect(warnCodes.has('math_latex_off')).toBe(true);
  });

  it('catches unclosed and invalid YAML frontmatter', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        navigation: {
          pages: [
            { title: 'Unclosed', path: 'unclosed' },
            { title: 'Invalid YAML', path: 'invalid' },
          ],
        },
      }),
      'unclosed.mdx': '---\ntitle: Oops\n\n# Body\n',
      'invalid.mdx': '---\ntitle: [unterminated\n---\n\n# Body\n',
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_FINDINGS);
    expect(result?.errors.some((e) => e.code === 'frontmatter_unclosed')).toBe(true);
    expect(result?.errors.some((e) => e.code === 'frontmatter_invalid_yaml')).toBe(true);
  });

  it.skipIf(!isPreviewBuilt)('validates OpenAPI, AsyncAPI, and GraphQL specs and excludes generated routes from missing MDX', async () => {
    const dir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'API Docs',
        navigation: {
          groups: [
            { group: 'Guides', pages: [{ title: 'Intro', path: 'intro' }] },
            { group: 'REST', openapi: 'api/openapi.yaml' },
            { group: 'Events', asyncapi: 'api/asyncapi.yaml' },
            { group: 'GraphQL', graphql: 'api/schema.graphql' },
            {
              group: 'Explicit',
              pages: [
                {
                  title: 'List Users',
                  path: 'custom-users',
                  openapi: 'api/openapi.yaml GET /users',
                },
              ],
            },
          ],
        },
      }),
      'intro.mdx': '# Intro\n',
      'custom-users.mdx': '# Users\n',
      'api/schemas/user.yaml': 'User:\n  type: object\n  properties:\n    id:\n      type: string\n',
      'api/openapi.yaml': [
        'openapi: 3.1.0',
        'info:',
        '  title: Users API',
        '  version: 1.0.0',
        'paths:',
        '  /users:',
        '    get:',
        '      summary: List users',
        '      responses:',
        "        '200':",
        '          description: OK',
        '          content:',
        '            application/json:',
        '              schema:',
        "                $ref: './schemas/user.yaml#/User'",
      ].join('\n'),
      'api/asyncapi.yaml': [
        'asyncapi: 3.0.0',
        'info:',
        '  title: Events API',
        '  version: 1.0.0',
        'channels:',
        '  signedUp:',
        '    address: user/signedup',
        '    messages:',
        '      signedUp:',
        '        payload:',
        '          type: object',
      ].join('\n'),
      'api/schema.graphql': 'type Query { hello: String! }\n',
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_OK);
    expect(result?.errors).toEqual([]);
    expect(result?.summary.specsChecked).toBe(3);
  });

  it.skipIf(!isPreviewBuilt)('reports every spec a publish would stop on, and skips them with --skip-specs', async () => {
    const dir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'Broken APIs',
        navigation: {
          groups: [
            { group: 'REST', openapi: 'api/openapi.yaml' },
            { group: 'Legacy', openapi: 'api/swagger.json' },
            { group: 'Events', asyncapi: 'api/asyncapi.yaml' },
            { group: 'GraphQL', graphql: 'api/schema.graphql' },
          ],
        },
      }),
      'api/openapi.yaml': [
        'openapi: 3.0.3',
        'info:',
        '  title: Broken API',
        "  version: '1.0'",
        'paths:',
        '  /items:',
        '    get:',
        '      responses:',
        "        '200':",
        "          $ref: '#/components/responses/Missing'",
      ].join('\n'),
      'api/swagger.json': JSON.stringify({ swagger: '2.0', info: { title: 'Legacy', version: '1.0' }, paths: {} }),
      'api/asyncapi.yaml': 'asyncapi: 2.6.0\ninfo:\n  title: Events\n  version: 1.0.0\nchannels: {}\n',
      'api/schema.graphql': 'type Query { broken( }\n',
    });

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_FINDINGS);
    const invalidSpecs = result?.errors.filter((e) => e.code === 'spec_invalid').map((e) => e.file);
    expect(invalidSpecs?.sort()).toEqual(['api/asyncapi.yaml', 'api/openapi.yaml', 'api/schema.graphql', 'api/swagger.json']);

    const skipped = await runJson(dir, { skipSpecs: true });
    expect(skipped.code).toBe(EXIT_OK);
    expect(skipped.result?.summary.specsChecked).toBe(0);
  });

  it.skipIf(!isPreviewBuilt)('reports a page set to an operation its spec does not have', async () => {
    const dir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'Missing operation',
        navigation: { pages: [{ title: 'Users', path: 'users', openapi: 'api.yaml DELETE /nope' }] },
      }),
      'users.mdx': '# Users\n',
      'api.yaml': "openapi: 3.0.3\ninfo: { title: A, version: '1' }\npaths:\n  /a:\n    get:\n      responses:\n        '200': { description: ok }\n",
    });

    const { result } = await runJson(dir);
    expect(result?.errors.map((e) => e.code)).toEqual(['spec_operation_not_found']);
  });

  it.skipIf(!isPreviewBuilt)('reports a list of specs and still reads the other ones', async () => {
    const dir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'Spec list',
        initialRoute: 'get-a',
        navigation: { groups: [{ group: 'REST', openapi: 'api.yaml' }, { group: 'GraphQL', graphql: ['a.graphql'] }] },
      }),
      'api.yaml': "openapi: 3.0.3\ninfo: { title: A, version: '1' }\npaths:\n  /a:\n    get:\n      responses:\n        '200': { description: ok }\n",
    });

    const { result } = await runJson(dir);
    expect(result?.errors.map((e) => e.message)).toEqual(['"graphql" must be the path or web address of one spec.']);
  });

  it('knows with --skip-specs that a page without a file may come from a spec', async () => {
    const dir = createWorkspace({
      'documentation.json': JSON.stringify({
        name: 'Skipped specs',
        initialRoute: 'api/get-users',
        navigation: { groups: [{ group: 'API', openapi: 'api/openapi.yaml' }] },
      }),
    });

    expect((await runJson(dir, { skipSpecs: true })).result?.errors).toEqual([]);
  });

  it('warns local_media_not_published, follows links inside the workspace and refuses the ones that leave it', async () => {
    const outsideSnippet = createOutsideFile('snippet.mdx', '<div>Outside</div>');
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        'logo-light': '/images/logo.png',
        favicon: { light: '/favicon.ico', dark: 'https://cdn.example.com/fav.ico' },
      }),
      'images/logo.png': 'png',
      'shared/note.mdx': 'A note.\n',
      'intro.mdx': [
        "import Leak from '/snippets/leak.mdx'",
        "import Note from '/snippets/note.mdx'",
        '',
        '![Local](/images/diagram.png)',
        '<Leak />',
        '<Note />',
      ].join('\n'),
    });
    mkdirSync(path.join(dir, 'snippets'));
    symlinkSync(outsideSnippet, path.join(dir, 'snippets/leak.mdx'));
    symlinkSync('../shared/note.mdx', path.join(dir, 'snippets/note.mdx'));

    const { code, result } = await runJson(dir);
    expect(code).toBe(EXIT_FINDINGS);
    expect(result?.warnings.filter((w) => w.code === 'local_media_not_published')).toHaveLength(3);
    expect(result?.errors.map((e) => e.code)).toEqual(['missing_snippet_import']);
    expect(result?.errors[0].message).toContain('leak.mdx');
  });

  it('supports --files filtering and rejects escaping --files with exit code 2', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        navigation: {
          pages: [
            { title: 'Good', path: 'intro' },
            { title: 'Broken', path: 'broken' },
          ],
        },
      }),
      'intro.mdx': '# Good\n',
      'broken.mdx': '<UnknownComponent />\n',
    });

    const filtered = await runJson(dir, { files: 'intro.mdx' });
    expect(filtered.code).toBe(EXIT_OK);
    expect(filtered.result?.errors).toEqual([]);

    const escaped = await runJson(dir, { files: '../outside.mdx' });
    expect(escaped.code).toBe(EXIT_ERROR);
    expect(escaped.stderr.join('\n')).toMatch(/is outside/);

    expect(escaped.result).toMatchObject({ ok: false, error: escaped.stderr[0] });

    const missingDir = await runJson(path.join(dir, 'does-not-exist'));
    expect(missingDir.code).toBe(EXIT_ERROR);
  });

  it('treats warnings as failures when --strict is enabled', async () => {
    const dir = createWorkspace({
      'documentation.json': baseConfig({
        'logo-light': '/images/logo.png',
      }),
      'intro.mdx': '# Intro\n',
    });

    const normal = await runJson(dir);
    expect(normal.code).toBe(EXIT_OK);
    expect(normal.result?.ok).toBe(true);
    expect(normal.result?.warnings.length).toBeGreaterThan(0);

    const strict = await runJson(dir, { strict: true });
    expect(strict.code).toBe(EXIT_FINDINGS);
    expect(strict.result?.ok).toBe(false);

    const printed: string[] = [];
    await runValidateCommand(dir, { strict: true, log: (msg) => printed.push(msg) });
    expect(printed.join('\n')).toContain('Warnings fail with --strict');
    expect(printed.join('\n')).not.toContain('Ready to publish');
  });
});

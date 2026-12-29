import { spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runBrokenLinksCommand } from '../commands/broken-links.js';
import { runLintCommand } from '../commands/lint.js';
import { runValidateCommand } from '../commands/validate.js';
import type { RoutabilityFailure } from '../broken-links/externalCheck.js';
import { isPreviewBuilt, usePackagedPreview } from './packaged-preview.js';

usePackagedPreview();

const CLI_DIST_PATH = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
const tempDirs: string[] = [];

function createTempDir(prefix = 'dai-thorough-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string | Buffer>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(root, relPath);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

function runCliSubprocess(args: string[]): Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_DIST_PATH, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

function captureOutput() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    log: (msg: string) => logs.push(msg),
    error: (msg: string) => errors.push(msg),
    stdout: () => logs.join('\n'),
    stderr: () => errors.join('\n'),
    parseJson: <T = unknown>() => JSON.parse(logs.join('\n')) as T,
  };
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral HTTP server');
  }
  return { server, port: address.port };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('thorough edge cases & adversarial verification', () => {
  it('drains > 150 KB JSON stdout completely on non-zero exit code over a pipe', async () => {
    const dir = createTempDir();
    const pages: Array<{ title: string; path: string }> = [];
    const files: Record<string, string> = {};

    // Generate enough broken links / unsupported components to push JSON well past 150 KB.
    for (let i = 0; i < 65; i++) {
      const slug = `page-${i}`;
      pages.push({ title: `Page ${i}`, path: slug });
      const badLinks = Array.from(
        { length: 12 },
        (_, j) => `- [Broken ${j}](/missing-target-${i}-${j})`,
      ).join('\n');
      files[`${slug}.mdx`] = `---\ntitle: Page ${i}\n---\n\n# Page ${i}\n\n${badLinks}\n`;
    }

    files['documentation.json'] = JSON.stringify({
      name: 'Large Pipe Test',
      initialRoute: 'page-0',
      navigation: {
        groups: [{ group: 'Docs', pages }],
      },
    });
    writeFiles(dir, files);

    const result = await runCliSubprocess(['broken-links', dir, '--json']);
    expect(result.exitCode).toBe(1);
    expect(Buffer.byteLength(result.stdout, 'utf8')).toBeGreaterThan(150_000);
    const parsed = JSON.parse(result.stdout) as {
      summary: { problems: number; byStatus: { broken: number } };
    };
    expect(parsed.summary.problems).toBe(65 * 12);
    expect(parsed.summary.byStatus.broken).toBe(65 * 12);
  }, 30_000);

  it('ignores unlisted README.md and draft paste.mdx by default, checks snippets/**, and checks unlisted files via --files', async () => {
    const dir = createTempDir();
    writeFiles(dir, {
      'documentation.json': JSON.stringify({
        name: 'Published Only',
        initialRoute: 'intro',
        navigation: {
          groups: [{ group: 'Start', pages: [{ title: 'Intro', path: 'intro' }] }],
        },
      }),
      'intro.mdx': '---\ntitle: Intro\n---\n\n# Intro\n\nWelcome to the guide.\n',
      'snippets/reusable.mdx': 'This snippet is clean and uses API.\n',
      'README.md': '# Repo README\n\n[Dead](/nope)\n\n<UnsupportedThing />\n\nZzzzztypoword.\n',
      'paste.mdx': '---\ntitle: Draft\n---\n\n<Info>Draft note</Info>\n\n[Broken](/nowhere)\n\nZzzzztypoword.\n',
    });

    const vOut = captureOutput();
    expect(await runValidateCommand(dir, { json: true, ...vOut })).toBe(0);
    expect(vOut.parseJson<{ summary: { filesChecked: number } }>().summary.filesChecked).toBe(3); // documentation.json + intro + snippet

    const bOut = captureOutput();
    expect(await runBrokenLinksCommand(dir, { json: true, ...bOut })).toBe(0);
    expect(bOut.parseJson<{ summary: { filesChecked: number } }>().summary.filesChecked).toBe(3); // documentation.json + intro + snippet

    const lOut = captureOutput();
    expect(await runLintCommand(dir, { json: true, failOn: 'warning', ...lOut })).toBe(0);
    expect(lOut.parseJson<{ summary: { filesChecked: number } }>().summary.filesChecked).toBe(2); // intro + snippet

    // Explicit --files MUST check unlisted paste.mdx
    const vFile = captureOutput();
    expect(await runValidateCommand(dir, { files: ['paste.mdx'], json: true, ...vFile })).toBe(1);
    expect(vFile.parseJson<{ errors: Array<{ code: string }> }>().errors.some((e) => e.code === 'unsupported_component')).toBe(true);

    const bFile = captureOutput();
    expect(await runBrokenLinksCommand(dir, { files: ['paste.mdx'], json: true, ...bFile })).toBe(1);
    expect(bFile.parseJson<{ summary: { byStatus: { broken: number } } }>().summary.byStatus.broken).toBe(1);

    const lFile = captureOutput();
    expect(await runLintCommand(dir, { files: ['paste.mdx'], failOn: 'warning', json: true, ...lFile })).toBe(1);
    expect(lFile.parseJson<{ summary: { warningCount: number } }>().summary.warningCount).toBeGreaterThan(0);
  }, 30_000);

  it('handles LaTeX math.latex true vs false and ignores currency prose', async () => {
    const mathPage = [
      '---',
      'title: Formulas',
      '---',
      '',
      '# Formulas',
      '',
      'Inline math: $\\frac{a_1}{b_2}$ and currency: Prices are $5 and $10 per seat.',
      '',
      '$$',
      '\\text{hello world} + \\sum_{i=0}^{n} x_i',
      '$$',
      '',
    ].join('\n');

    const mathOnDir = createTempDir();
    writeFiles(mathOnDir, {
      'documentation.json': JSON.stringify({
        name: 'Math On',
        initialRoute: 'formulas',
        math: { latex: true },
        navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Formulas', path: 'formulas' }] }] },
      }),
      'formulas.mdx': mathPage,
    });
    const onOut = captureOutput();
    expect(await runValidateCommand(mathOnDir, { strict: true, json: true, ...onOut })).toBe(0);
    expect(onOut.parseJson<{ warnings: unknown[]; errors: unknown[] }>().warnings).toHaveLength(0);
    const onLinks = captureOutput();
    expect(await runBrokenLinksCommand(mathOnDir, { json: true, ...onLinks })).toBe(0);

    const mathOffDir = createTempDir();
    writeFiles(mathOffDir, {
      'documentation.json': JSON.stringify({
        name: 'Math Off',
        initialRoute: 'formulas',
        math: { latex: false },
        navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Formulas', path: 'formulas' }] }] },
      }),
      'formulas.mdx': mathPage,
    });
    const offOut = captureOutput();
    await runValidateCommand(mathOffDir, { json: true, ...offOut });
    expect(offOut.parseJson<{ warnings: Array<{ code: string }> }>().warnings.some((w) => w.code === 'math_latex_off')).toBe(true);

    const currencyDir = createTempDir();
    writeFiles(currencyDir, {
      'documentation.json': JSON.stringify({
        name: 'Currency',
        initialRoute: 'pricing',
        math: { latex: false },
        navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Pricing', path: 'pricing' }] }] },
      }),
      'pricing.mdx': '---\ntitle: Pricing\n---\n\nPrices are $5 and $10 per seat.\n',
    });
    const curOut = captureOutput();
    expect(await runValidateCommand(currencyDir, { strict: true, json: true, ...curOut })).toBe(0);
  });

  it('supports .jsx/.tsx snippet imports, never executes ---js frontmatter, and handles BOM + CRLF', async () => {
    const dir = createTempDir();
    const g = globalThis as Record<string, unknown>;
    delete g.__daiRceTest;

    writeFiles(dir, {
      'documentation.json': JSON.stringify({
        name: 'Snippets & Frontmatter',
        initialRoute: 'demo',
        navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Demo', path: 'demo' }] }] },
      }),
      'snippets/demo.tsx': 'export const Demo = () => <div>Hello</div>;\n',
      'snippets/widget.jsx': 'export const Widget = () => <span>Widget</span>;\n',
      'demo.mdx':
        '\uFEFF---js\r\n' +
        'globalThis.__daiRceTest = true;\r\n' +
        'throw new Error("must never execute");\r\n' +
        '---\r\n' +
        '\r\n' +
        'import { Demo } from "/snippets/demo.tsx";\r\n' +
        'import { Widget } from "/snippets/widget.jsx";\r\n' +
        '\r\n' +
        '# Demo\r\n' +
        '\r\n' +
        '<Demo />\r\n' +
        '<Widget />\r\n',
    });

    const vOut = captureOutput();
    expect(await runValidateCommand(dir, { strict: true, json: true, ...vOut })).toBe(0);
    expect(g.__daiRceTest).toBeUndefined();

    const bOut = captureOutput();
    expect(await runBrokenLinksCommand(dir, { json: true, ...bOut })).toBe(0);

    const lOut = captureOutput();
    expect(await runLintCommand(dir, { json: true, failOn: 'warning', ...lOut })).toBe(0);
  });

  it.skipIf(!isPreviewBuilt)('handles deep navigation, specs, duplicate anchors, Step/Expandable/Update anchors, redirect chains/cycles, encoded assets, and --links-to', async () => {
    const dir = createTempDir();
    writeFiles(dir, {
      'documentation.json': JSON.stringify({
        name: 'Deep Site',
        initialRoute: 'intro',
        redirects: [
          { source: '/hop1', destination: '/hop2' },
          { source: '/hop2', destination: '/hop3' },
          { source: '/hop3', destination: '/target' },
          { source: '/cycle-a', destination: '/cycle-b' },
          { source: '/cycle-b', destination: '/cycle-c' },
          { source: '/cycle-c', destination: '/cycle-a' },
          { source: '/dead-redir', destination: '/missing-final' },
        ],
        hidden: {
          pages: [{ title: 'Secret', path: 'secret' }],
        },
        navigation: {
          versions: [
            {
              version: 'v1',
              tabs: [
                {
                  tab: 'Docs',
                  dropdowns: [
                    {
                      dropdown: 'Core',
                      groups: [
                        {
                          group: 'Guides',
                          pages: [
                            { title: 'Intro', path: 'intro' },
                            { title: 'Target', path: 'target' },
                            { title: 'Bad Spec Op', path: 'bad-op', openapi: 'api/openapi.yaml GET /does-not-exist' },
                          ],
                          menus: [
                            {
                              menu: 'Deep',
                              pages: [{ title: 'Nested', path: 'nested' }],
                            },
                          ],
                        },
                        { group: 'REST', openapi: 'api/openapi.yaml' },
                        { group: 'Escape', openapi: 'escape/openapi.yaml' },
                        { group: 'Swagger2', openapi: 'api/swagger.json' },
                        { group: 'Async', asyncapi: 'api/asyncapi.yaml' },
                        { group: 'GraphQL', graphql: 'api/schema.graphql' },
                        { group: 'Remote', openapi: 'https://example.com/openapi.json' },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      }),
      'images/my pic.png': Buffer.from([137, 80, 78, 71]),
      'api/common.json': JSON.stringify({ components: { schemas: { 'a/b~c': { type: 'string' } } } }),
      'api/openapi.yaml': [
        'openapi: 3.1.0',
        'info:',
        '  title: Test API',
        '  version: 1.0.0',
        'paths:',
        '  /items:',
        '    get:',
        '      summary: List items',
        '      responses:',
        '        "200":',
        '          description: ok',
        '          content:',
        '            application/json:',
        '              schema:',
        '                $ref: "./common.json#/components/schemas/a~1b~0c"',
      ].join('\n'),
      'escape/openapi.yaml': [
        'openapi: 3.1.0',
        'info: { title: Escape, version: "1" }',
        'paths:',
        '  /a:',
        '    get:',
        '      responses:',
        '        "400": { $ref: "../../../etc/passwd" }',
      ].join('\n'),
      'api/swagger.json': JSON.stringify({
        swagger: '2.0',
        info: { title: 'Legacy', version: '1.0' },
        paths: { '/ping': { get: { responses: { '200': { description: 'pong' } } } } },
      }),
      'api/asyncapi.yaml': [
        'asyncapi: 3.0.0',
        'info:',
        '  title: Events',
        '  version: 1.0.0',
        'channels:',
        '  user.created:',
        '    address: user/created',
      ].join('\n'),
      'api/schema.graphql': 'type Query { hello: String }\ntype Mutation { ping: Boolean }\n',
      'bad-op.mdx': '---\ntitle: Bad Op\n---\n\n# Bad Op\n',
      'secret.mdx': '---\ntitle: Secret\n---\n\n# Secret\n',
      'nested.mdx': '---\ntitle: Nested\n---\n\n# Nested\n',
      'target.mdx': [
        '---',
        'title: Target',
        '---',
        '',
        '## Setup',
        '## Setup',
        '## Setup',
        '',
        '<Steps>',
        '  <Step title="Plain Step">Default p</Step>',
        '  <Step title="Heading Step" titleType="h3">Heading</Step>',
        '</Steps>',
        '',
        '<Expandable title="More Details" title-type="h2">Body</Expandable>',
        '<Update label="2026-12">Released</Update>',
        '<div id="custom-id">Custom</div>',
        '',
      ].join('\n'),
      'intro.mdx': [
        '---',
        'title: Intro',
        '---',
        '',
        '![Pic](/images/my%20pic.png)',
        '[Deep menu](/nested)',
        '[Hidden page](/secret)',
        '[3-hop redirect](/hop1)',
        '[Dup 1](/target#setup)',
        '[Dup 2](/target#setup-1)',
        '[Dup 3](/target#setup-2)',
        '[Valid Step](/target#heading-step)',
        '[Broken Step](/target#plain-step)',
        '[Valid Expandable](/target#more-details)',
        '[Valid Update](/target#2026-12)',
        '[Valid ID](/target#custom-id)',
        '[Redirect cycle](/cycle-a)',
        '[Dead redirect](/dead-redir)',
        '[OpenAPI page](/api/get-items)',
        '',
      ].join('\n'),
    });

    const vOut = captureOutput();
    expect(await runValidateCommand(dir, { json: true, ...vOut })).toBe(1);
    const vJson = vOut.parseJson<{ errors: Array<{ code: string; message: string }> }>();
    expect(vJson.errors.some((e) => e.message.includes('passwd'))).toBe(true);
    expect(vJson.errors.some((e) => e.message.includes('/does-not-exist'))).toBe(true);

    const bOut = captureOutput();
    expect(await runBrokenLinksCommand(dir, { json: true, ...bOut })).toBe(1);
    const bJson = bOut.parseJson<{ groups: Array<{ targetKey: string; reason: string }> }>();
    const reasons = new Map(bJson.groups.map((g) => [g.targetKey, g.reason]));
    expect(reasons.get('target#plain-step')).toBe('anchor_not_found');
    expect(reasons.get('cycle-a')).toBe('redirect_loop');
    expect(reasons.get('dead-redir')).toBe('redirect_target_missing');
    // Valid targets must NOT be reported:
    expect(reasons.has('nested')).toBe(false);
    expect(reasons.has('secret')).toBe(false);
    expect(reasons.has('hop1')).toBe(false);
    expect(reasons.has('target#setup-2')).toBe(false);
    expect(reasons.has('target#heading-step')).toBe(false);
    expect(reasons.has('target#more-details')).toBe(false);
    expect(reasons.has('target#2026-12')).toBe(false);
    expect(reasons.has('target#custom-id')).toBe(false);
    expect(reasons.has('api/get-items')).toBe(false);
    expect(reasons.has('images/my pic.png')).toBe(false);

    // Reverse lookup resolves redirect chain /hop1 -> /target
    const revOut = captureOutput();
    expect(await runBrokenLinksCommand(dir, { linksTo: '/target', json: true, ...revOut })).toBe(0);
    const revJson = revOut.parseJson<{ places: Array<{ raw: string }> }>();
    expect(revJson.places.some((m) => m.raw === '/hop1')).toBe(true);
  });

  it('blocks SSRF redirects to loopback, link-local, RFC1918, and IPv4-mapped IPv6 using real local HTTP servers', async () => {
    let internalHits = 0;
    const internal = await startServer((_req, res) => {
      internalHits += 1;
      res.writeHead(200);
      res.end('SECRET');
    });

    const publicServer = await startServer((req, res) => {
      if (req.url === '/head405') {
        if (req.method === 'HEAD') {
          res.writeHead(405);
          res.end();
        } else {
          res.writeHead(200);
          res.end('ok');
        }
      } else if (req.url === '/gone') {
        res.writeHead(410);
        res.end();
      } else if (req.url === '/notfound') {
        res.writeHead(404);
        res.end();
      } else if (req.url === '/botwall') {
        res.writeHead(403);
        res.end();
      } else if (req.url === '/err500') {
        res.writeHead(500);
        res.end();
      } else if (req.url === '/redir-loopback') {
        res.writeHead(302, { Location: `http://127.0.0.1:${internal.port}/secret` });
        res.end();
      } else if (req.url === '/redir-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      } else if (req.url === '/redir-v6mapped') {
        res.writeHead(302, { Location: `http://[::ffff:127.0.0.1]:${internal.port}/secret` });
        res.end();
      } else if (req.url === '/redir-rfc1918') {
        res.writeHead(302, { Location: 'http://10.0.0.1/admin' });
        res.end();
      } else {
        res.writeHead(200);
        res.end('ok');
      }
    });

    try {
      const dir = createTempDir();
      writeFiles(dir, {
        'documentation.json': JSON.stringify({
          name: 'SSRF Test',
          initialRoute: 'links',
          navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Links', path: 'links' }] }] },
        }),
        'links.mdx': [
          '[Fallback](http://fallback.example/head405)',
          '[NotFound](http://notfound.example/notfound)',
          '[Gone](http://gone.example/gone)',
          '[BotWall](http://botwall.example/botwall)',
          '[Err500](http://err500.example/err500)',
          '[SSRF1](http://ssrf1.example/redir-loopback)',
          '[SSRF2](http://ssrf2.example/redir-metadata)',
          '[SSRF3](http://ssrf3.example/redir-v6mapped)',
          '[SSRF4](http://ssrf4.example/redir-rfc1918)',
        ].join('\n'),
      });

      const allowedHosts = new Set([
        'fallback.example',
        'notfound.example',
        'gone.example',
        'botwall.example',
        'err500.example',
        'ssrf1.example',
        'ssrf2.example',
        'ssrf3.example',
        'ssrf4.example',
      ]);

      const routableCheck = async (rawUrl: string): Promise<RoutabilityFailure | null> => {
        const parsed = new URL(rawUrl);
        if (allowedHosts.has(parsed.hostname)) return null;
        return 'blocked';
      };

      const fetchImpl: typeof fetch = async (input, init) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const parsed = new URL(raw);
        if (allowedHosts.has(parsed.hostname)) {
          parsed.hostname = '127.0.0.1';
          parsed.port = String(publicServer.port);
          return fetch(parsed.href, init);
        }
        return fetch(input, init);
      };

      const out = captureOutput();
      const code = await runBrokenLinksCommand(dir, {
        checkExternal: true,
        json: true,
        fetchImpl,
        routableCheck,
        ...out,
      });

      expect(internalHits).toBe(0);
      expect(code).toBe(1);

      const report = out.parseJson<{
        groups: Array<{ targetKey: string; status: string; reason: string; httpStatus?: number }>;
      }>();
      const byTarget = new Map(report.groups.map((g) => [g.targetKey, g]));

      expect(byTarget.has('http://fallback.example/head405')).toBe(false);
      expect(byTarget.get('http://notfound.example/notfound')?.status).toBe('broken');
      expect(byTarget.get('http://gone.example/gone')?.status).toBe('broken');
      expect(byTarget.get('http://botwall.example/botwall')?.status).toBe('unverified');
      expect(byTarget.get('http://err500.example/err500')?.status).toBe('unverified');
      expect(byTarget.get('http://ssrf1.example/redir-loopback')?.status).toBe('unverified');
      expect(byTarget.get('http://ssrf2.example/redir-metadata')?.status).toBe('unverified');
      expect(byTarget.get('http://ssrf3.example/redir-v6mapped')?.status).toBe('unverified');
      expect(byTarget.get('http://ssrf4.example/redir-rfc1918')?.status).toBe('unverified');
    } finally {
      await new Promise<void>((resolve) => publicServer.server.close(() => resolve()));
      await new Promise<void>((resolve) => internal.server.close(() => resolve()));
    }
  });

  it('rejects unsafe .vale.ini even in an empty workspace (0 pages) and hardens Vale sandbox edge cases', async () => {
    const emptyUnsafe = createTempDir();
    writeFiles(emptyUnsafe, {
      'documentation.json': JSON.stringify({
        name: 'Empty Unsafe',
        navigation: { groups: [{ group: 'Empty', pages: [] }] },
      }),
      '.vale.ini': 'StylesPath = styles\n[*.md]\nTransform = /bin/sh\n',
    });
    const out1 = captureOutput();
    expect(await runLintCommand(emptyUnsafe, out1)).toBe(2);
    expect(out1.stderr()).toContain('Transform');

    const badFormats = createTempDir();
    writeFiles(badFormats, {
      'documentation.json': JSON.stringify({
        name: 'Bad Formats',
        navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Home', path: 'home' }] }] },
      }),
      'home.mdx': '# Home\n\nClean text.\n',
      '.vale.ini': 'StylesPath = styles\n[formats]\ncustom = sh\n',
    });
    const out2 = captureOutput();
    expect(await runLintCommand(badFormats, out2)).toBe(2);

    const outsideStyles = createTempDir();
    const stylesTarget = createTempDir('dai-styles-ext-');
    writeFiles(outsideStyles, {
      'documentation.json': JSON.stringify({
        name: 'Symlink Styles',
        navigation: { groups: [{ group: 'Docs', pages: [{ title: 'Home', path: 'home' }] }] },
      }),
      'home.mdx': '# Home\n\nClean text.\n',
      '.vale.ini': 'StylesPath = styles\n[*.mdx]\nBasedOnStyles = Vale\n',
    });
    symlinkSync(stylesTarget, path.join(outsideStyles, 'styles'));
    const out3 = captureOutput();
    expect(await runLintCommand(outsideStyles, out3)).toBe(2);

    // ReDoS pattern in accept.txt, dash-prefixed filename, and non-UTF-8 page must not hang or execute options
    const resilient = createTempDir();
    writeFiles(resilient, {
      'documentation.json': JSON.stringify({
        name: 'Resilient',
        navigation: {
          groups: [
            {
              group: 'Docs',
              pages: [
                { title: 'Dash', path: '--version' },
                { title: 'Binary', path: 'binary' },
              ],
            },
          ],
        },
      }),
      '--version.mdx': '---\ntitle: Dash\n---\n\nPaperguide is clean aaaaaaaaaaaaaaaaaaaaaaaaaa! Documentation.AI works.\n',
      'binary.mdx': Buffer.from([0xff, 0xfe, 0x00, 0x01]),
      '.vale/styles/config/vocabularies/DocumentationAI/accept.txt': '(a+)+\n(?i)paperguide\n',
    });
    const out4 = captureOutput();
    expect(await runLintCommand(resilient, { json: true, failOn: 'warning', ...out4 })).toBe(1); // binary.mdx was not read
    const json4 = out4.parseJson<{
      summary: { filesChecked: number };
      unreadablePages: Array<{ file: string }>;
      findings: Array<{ match: string }>;
    }>();
    expect(json4.summary.filesChecked).toBe(1);
    expect(json4.unreadablePages.some((page) => page.file === 'binary.mdx')).toBe(true);
    expect(json4.findings.some((f) => f.match === 'Paperguide')).toBe(false);
  }, 30_000);
});

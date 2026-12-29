import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  checkUrl,
  checkUrlIsRoutable,
  isPubliclyRoutableAddress,
  type RoutabilityFailure,
} from '../broken-links/externalCheck.js';
import {
  runBrokenLinksCommand,
  type BrokenLinksReport,
} from '../commands/broken-links.js';
import { isPreviewBuilt, usePackagedPreview } from './packaged-preview.js';

usePackagedPreview();

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dai-broken-links-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string | object>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(root, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    writeFileSync(absPath, text, 'utf8');
  }
}

function captureOutput() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    errors,
    log: (msg: string) => logs.push(msg),
    error: (msg: string) => errors.push(msg),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('dai broken-links', () => {
  it.skipIf(!isPreviewBuilt)('passes valid internal, relative, redirect, anchor, menu, hidden, and OpenAPI links with zero network calls', async () => {
    const dir = makeTempDir();
    const fetchSpy = vi.fn(() => {
      throw new Error('fetch must not be called when checkExternal is false');
    });

    writeFiles(dir, {
      'documentation.json': {
        name: 'Test Docs',
        url: 'https://docs.example.com',
        navigation: {
          tabs: [
            {
              tab: 'Docs',
              groups: [
                {
                  group: 'Start',
                  pages: [
                    { title: 'Home', path: 'index' },
                    { title: 'Setup', path: 'guides/setup' },
                    { title: 'Components', path: 'guides/components' },
                  ],
                },
                {
                  group: 'API',
                  openapi: 'api/openapi.json',
                },
              ],
            },
          ],
          menus: [
            {
              menu: 'More',
              pages: [{ title: 'Menu Page', path: 'more/menu-page' }],
            },
          ],
        },
        hidden: {
          pages: [{ title: 'Hidden', path: 'hidden/secret-doc' }],
        },
        redirects: [
          { source: '/old-setup', destination: '/guides/setup' },
          { source: '/legacy/:page', destination: '/guides/:page' },
        ],
        navbar: {
          actions: {
            primary: { title: 'Start', link: '/guides/setup' },
            links: [{ title: 'External', link: 'https://example.org/docs' }],
          },
        },
        footer: {
          links: [
            {
              header: 'Docs',
              items: [{ label: 'Components', href: '/guides/components' }],
            },
          ],
          socials: {
            github: 'https://github.com/example/repo',
          },
        },
      },
      'api/openapi.json': {
        openapi: '3.0.0',
        info: { title: 'API', version: '1.0.0' },
        paths: {
          '/users/{id}': {
            get: { summary: 'Get user', responses: { '200': { description: 'ok' } } },
          },
        },
      },
      'images/logo.png': 'fake-png',
      'index.mdx': `---
title: Home
---

Read [Setup](/guides/setup#install), [Old](/old-setup#install), [Wildcard](/legacy/components#step-one).
Visit [Menu](/more/menu-page), [Hidden](/hidden/secret-doc), [API](/api/get-users-id).
Same-site absolute: [Absolute](https://docs.example.com/guides/setup#options-1).
Local image: ![Logo](/images/logo.png) and remote ![Remote](https://cdn.example.com/banner.png).
External link skipped by default: [Example](https://example.org/landing).
Ignored schemes: [Mail](mailto:test@example.com) [Tel](tel:+123456).

\`\`\`md
[Not a real link](/does-not-exist)
\`\`\`
Inline code \`[also ignored](/nope)\`.
`,
      'guides/setup.mdx': `---
title: Setup
---

## Install

## Options

## Options

Relative link to sibling: [Components](./components#custom-anchor).
Relative link up: [Home](../index).
Relative image: <img src="../images/logo.png" alt="Logo" />
`,
      'guides/components.mdx': `---
title: Components
---

<Step title="Step One" title-type="h2">Content</Step>
<Expandable title="Details" title-type="h3">More</Expandable>
<Update label="v1.2">Changes</Update>
<div id="custom-anchor">Target</div>

Link to anchors: [Expand](#details) [Update](#v12).
`,
      'more/menu-page.mdx': '# Menu Page\n',
      'hidden/secret-doc.mdx': '# Hidden Page\n',
    });

    const out = captureOutput();
    const code = await runBrokenLinksCommand(dir, {
      json: true,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: out.log,
      error: out.error,
    });

    const report = JSON.parse(out.logs.join('\n')) as BrokenLinksReport;
    expect(report.groups).toEqual([]);
    expect(code).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(report.summary.byStatus.broken).toBe(0);
    expect(report.summary.externalSkipped).toBe(3);
  });

  it('reports broken pages, redirect loops, redirect dead-ends, grouped occurrences, and config links', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'Broken Docs',
        navigation: {
          pages: [
            { title: 'Home', path: 'index' },
            { title: 'Guide', path: 'guide' },
          ],
        },
        redirects: [
          { source: '/loop-a', destination: '/loop-b' },
          { source: '/loop-b', destination: '/loop-a' },
          { source: '/dead-redir', destination: '/gone-target' },
        ],
        navbar: {
          actions: {
            primary: { title: 'Dead CTA', link: '/missing-cta' },
          },
        },
        footer: {
          links: [
            {
              header: 'Links',
              items: [{ label: 'Dead Footer', href: '/missing-footer' }],
            },
          ],
        },
      },
      'index.mdx': `
[First](/missing-page)
[Second](/missing-page)
[Loop](/loop-a)
[Dead](/dead-redir)
`,
      'guide.mdx': `
[Third](/missing-page)
[Loop B](/loop-b)
`,
    });

    const out = captureOutput();
    const code = await runBrokenLinksCommand(dir, {
      json: true,
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(1);
    const report = JSON.parse(out.logs.join('\n')) as BrokenLinksReport;

    const missingGroup = report.groups.find(
      (g) => g.reason === 'page_not_found' && g.targetKey === 'missing-page',
    );
    expect(missingGroup).toBeDefined();
    expect(missingGroup?.count).toBe(3);
    expect(missingGroup?.pageCount).toBe(2);

    const loopGroup = report.groups.find((g) => g.reason === 'redirect_loop');
    expect(loopGroup).toBeDefined();
    expect(loopGroup?.targetKey).toBe('loop-a');
    // 2 page links (/loop-a, /loop-b) + 2 config redirect destinations (/loop-b, /loop-a)
    expect(loopGroup?.count).toBe(4);

    const deadRedirGroup = report.groups.find(
      (g) => g.reason === 'redirect_target_missing' && g.targetKey === 'dead-redir',
    );
    expect(deadRedirGroup).toBeDefined();

    expect(
      report.groups.some((g) => g.reason === 'page_not_found' && g.targetKey === 'missing-cta'),
    ).toBe(true);
    expect(
      report.groups.some((g) => g.reason === 'page_not_found' && g.targetKey === 'missing-footer'),
    ).toBe(true);
  });

  it('checks missing #anchor and respects --skip-anchors and plain Step title-type', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'Anchor Docs',
        navigation: {
          pages: [
            { title: 'Home', path: 'index' },
            { title: 'Target', path: 'target' },
          ],
        },
      },
      'index.mdx': `
[Bad](/target#does-not-exist)
[Plain Step](/target#plain-step)
`,
      'target.mdx': `
# Real Heading

<Step title="Plain Step">No id minted</Step>
`,
    });

    const out1 = captureOutput();
    const code1 = await runBrokenLinksCommand(dir, {
      json: true,
      log: out1.log,
      error: out1.error,
    });
    expect(code1).toBe(1);
    const report1 = JSON.parse(out1.logs.join('\n')) as BrokenLinksReport;
    expect(report1.groups.map((g) => g.targetKey).sort()).toEqual([
      'target#does-not-exist',
      'target#plain-step',
    ]);
    expect(report1.groups.every((g) => g.reason === 'anchor_not_found')).toBe(true);

    const out2 = captureOutput();
    const code2 = await runBrokenLinksCommand(dir, {
      skipAnchors: true,
      json: true,
      log: out2.log,
      error: out2.error,
    });
    expect(code2).toBe(0);
    const report2 = JSON.parse(out2.logs.join('\n')) as BrokenLinksReport;
    expect(report2.summary.byStatus.broken).toBe(0);
  });

  it('detects missing local image assets, traversal paths, and symlink escapes', async () => {
    const dir = makeTempDir();
    const outsideDir = makeTempDir('dai-outside-');
    const outsideImg = path.join(outsideDir, 'secret.png');
    writeFileSync(outsideImg, 'secret-data', 'utf8');

    writeFiles(dir, {
      'documentation.json': {
        name: 'Asset Docs',
        navigation: { pages: [{ title: 'Home', path: 'index' }] },
      },
      'images/ok.png': 'ok',
      'index.mdx': `
![OK](/images/ok.png)
![Missing](/images/missing.png)
![Escape](../../outside/secret.png)
![Symlink](/images/escape-link.png)
<img src="/images/missing-jsx.svg" />
![Remote](https://cdn.example.com/nope.png)
`,
    });

    symlinkSync(outsideImg, path.join(dir, 'images/escape-link.png'));

    const out = captureOutput();
    const code = await runBrokenLinksCommand(dir, {
      json: true,
      log: out.log,
      error: out.error,
    });

    expect(code).toBe(1);
    const report = JSON.parse(out.logs.join('\n')) as BrokenLinksReport;
    expect(report.groups.every((g) => g.reason === 'asset_not_found')).toBe(true);
    expect(report.groups.map((g) => g.targetKey).sort()).toEqual([
      '../../outside/secret.png',
      'images/escape-link.png',
      'images/missing-jsx.svg',
      'images/missing.png',
    ]);
    expect(report.summary.byStatus.broken).toBe(4);
  });

  it('supports --links-to reverse lookup for page and page#anchor and exits 0', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'Reverse Docs',
        navigation: {
          pages: [
            { title: 'Home', path: 'index' },
            { title: 'Guide', path: 'guides/install' },
          ],
        },
        redirects: [{ source: '/install-old', destination: '/guides/install' }],
      },
      'index.mdx': `Line 1
[Install](/guides/install)
[Section](/guides/install#macos)
[Via Redirect](/install-old)
[Unrelated broken](/nope)
`,
      'guides/install.mdx': '# Install\n\n## macOS\n',
    });

    const pageOut = captureOutput();
    const pageCode = await runBrokenLinksCommand(dir, {
      linksTo: '/guides/install',
      json: true,
      log: pageOut.log,
      error: pageOut.error,
    });
    expect(pageCode).toBe(0);
    const pageJson = JSON.parse(pageOut.logs.join('\n')) as {
      count: number;
      places: Array<{ file: string; line: number; raw: string }>;
    };
    expect(pageJson.count).toBe(4);
    expect(pageJson.places.map((place) => `${place.file}:${place.line}`)).toEqual([
      'index.mdx:2',
      'index.mdx:3',
      'index.mdx:4',
      'documentation.json:0',
    ]);

    const anchorOut = captureOutput();
    const anchorCode = await runBrokenLinksCommand(dir, {
      linksTo: 'guides/install#macos',
      log: anchorOut.log,
      error: anchorOut.error,
    });
    expect(anchorCode).toBe(0);
    expect(anchorOut.logs.join('\n')).toContain('index.mdx:3:');
    expect(anchorOut.logs.join('\n')).not.toContain('index.mdx:2:');
  });

  it("accepts the site's own path only where a link spells it out", async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'Subpath',
        initialRoute: 'intro',
        navigation: { pages: [{ title: 'Intro', path: 'intro' }, { title: 'Setup', path: 'guides/setup' }] },
        redirects: [{ source: '/old', destination: '/guides/setup' }],
      },
      'intro.mdx': [
        '<a href="/docs/guides/setup#install">Setup</a>',
        '<a href="/help/docs/old">Old setup</a>',
        '<a href="/guides/setup">Setup at the root</a>',
        '<a href="/docs/guides/setup#gone">Missing heading</a>',
        '<a href="/docs/missing">Missing page</a>',
        '',
        '[Markdown link](/docs/guides/setup)',
        '',
        '<Card title="Setup" href="/docs/guides/setup" />',
        '<Card title="Setup" href="!/docs/guides/setup" />',
      ].join('\n'),
      'guides/setup.mdx': '## Install\n\nSteps.\n',
    });

    const { log, logs } = captureOutput();
    expect(await runBrokenLinksCommand(dir, { json: true, log })).toBe(1);
    const report = JSON.parse(logs[0]) as BrokenLinksReport;
    expect(Object.fromEntries(report.groups.map(({ targetKey, places }) => [targetKey, places.map(({ line }) => line)]))).toEqual({
      'guides/setup#gone': [4],
      'docs/missing': [5],
      'docs/guides/setup': [7, 9],
    });

    const linksToOut = captureOutput();
    await runBrokenLinksCommand(dir, { json: true, linksTo: '/guides/setup', log: linksToOut.log });
    expect(JSON.parse(linksToOut.logs[0]).count).toBe(6);
  });

  it('checks a raw <a> against the site path that documentation.json declares', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'Subpath',
        url: 'https://acme.example/docs',
        initialRoute: 'intro',
        navigation: { pages: [{ title: 'Intro', path: 'intro' }] },
      },
      'intro.mdx': [
        '<a href="/docs">Docs home</a>',
        '<a href="/docs/intro">Intro</a>',
        '<a href="/pricing">Another page of the company</a>',
        '<a href="/docs/missing">Missing page</a>',
      ].join('\n'),
    });

    const { log, logs } = captureOutput();
    expect(await runBrokenLinksCommand(dir, { json: true, log })).toBe(1);
    const report = JSON.parse(logs[0]) as BrokenLinksReport;
    expect(report.groups.map(({ targetKey }) => targetKey)).toEqual(['missing']);
  });

  it('reads a page that starts with a byte order mark', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': { name: 'Docs', navigation: { pages: [{ title: 'Home', path: 'index' }] } },
      'index.mdx': '\uFEFF---\ntitle: Home\ndescription: Values < 10 and {braces}\n---\n\n[Missing](/nope)\n',
    });
    const out = captureOutput();
    expect(await runBrokenLinksCommand(dir, { json: true, log: out.log, error: out.error })).toBe(1);
    const report = JSON.parse(out.logs.join('\n')) as BrokenLinksReport;
    expect(report.groups.map(({ reason, places }) => [reason, places[0].line])).toEqual([['page_not_found', 6]]);
  });

  it('handles external checks (404 broken, 403 unverified, --strict, HEAD->GET fallback, SSRF)', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'External Docs',
        navigation: { pages: [{ title: 'Home', path: 'index' }] },
      },
      'index.mdx': `
[OK](https://ok.example/page)
[HeadBlocked](https://get-only.example/doc)
[Forbidden](https://waf.example/protected)
[Missing](https://dead.example/404)
`,
    });

    const allowPublic: (url: string, seen?: Map<string, RoutabilityFailure | null>) => Promise<RoutabilityFailure | null> =
      async () => null;

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === 'https://ok.example/page') return new Response(null, { status: 200 });
      if (url === 'https://get-only.example/doc') {
        return new Response(null, { status: method === 'HEAD' ? 405 : 200 });
      }
      if (url === 'https://waf.example/protected') return new Response(null, { status: 403 });
      if (url === 'https://dead.example/404') return new Response(null, { status: 404 });
      return new Response(null, { status: 500 });
    });

    const out = captureOutput();
    const code = await runBrokenLinksCommand(dir, {
      checkExternal: true,
      json: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
      routableCheck: allowPublic,
      log: out.log,
      error: out.error,
    });
    expect(code).toBe(1);
    const report = JSON.parse(out.logs.join('\n')) as BrokenLinksReport;
    expect(report.summary.byStatus.broken).toBe(1);
    expect(report.summary.byStatus.unverified).toBe(1);
    expect(report.groups.find((g) => g.targetKey === 'https://dead.example/404')?.reason).toBe(
      'external_not_found',
    );
    expect(report.groups.find((g) => g.targetKey === 'https://waf.example/protected')?.reason).toBe(
      'external_unverified',
    );

    // Only unverified (403) should exit 0 normally, exit 1 with --strict
    const unverifiedDir = makeTempDir();
    writeFiles(unverifiedDir, {
      'documentation.json': {
        name: 'Strict Docs',
        navigation: { pages: [{ title: 'Home', path: 'index' }] },
      },
      'index.mdx': '[WAF](https://waf.example/protected)\n',
    });

    const nonStrictOut = captureOutput();
    const nonStrictCode = await runBrokenLinksCommand(unverifiedDir, {
      checkExternal: true,
      strict: false,
      fetchImpl: mockFetch as unknown as typeof fetch,
      routableCheck: allowPublic,
      log: nonStrictOut.log,
      error: nonStrictOut.error,
    });
    expect(nonStrictCode).toBe(0);
    expect(nonStrictOut.logs.join('\n')).toContain('No broken links');

    const strictOut = captureOutput();
    const strictCode = await runBrokenLinksCommand(unverifiedDir, {
      checkExternal: true,
      strict: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
      routableCheck: allowPublic,
      log: strictOut.log,
      error: strictOut.error,
    });
    expect(strictCode).toBe(1);
    expect(strictOut.logs.join('\n')).toContain('Unchecked links fail with --strict');
    expect(strictOut.logs.join('\n')).not.toContain('No broken links');
  });

  it('blocks SSRF to private/loopback/metadata IPs and redirect-to-private-IP hops', async () => {
    expect(isPubliclyRoutableAddress('93.184.216.34')).toBe(true);
    expect(isPubliclyRoutableAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);

    expect(isPubliclyRoutableAddress('127.0.0.1')).toBe(false);
    expect(isPubliclyRoutableAddress('10.0.0.1')).toBe(false);
    expect(isPubliclyRoutableAddress('192.168.1.1')).toBe(false);
    expect(isPubliclyRoutableAddress('169.254.169.254')).toBe(false);
    expect(isPubliclyRoutableAddress('::1')).toBe(false);
    expect(isPubliclyRoutableAddress('fd00::1')).toBe(false);
    expect(isPubliclyRoutableAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPubliclyRoutableAddress('::ffff:169.254.169.254')).toBe(false);

    // DNS ENOTFOUND -> unresolvable -> broken
    const notFoundResult = await checkUrl('https://nonexistent.invalid/page', {
      lookup: async (hostname) => {
        if (hostname !== 'nonexistent.invalid') return [{ address: '93.184.216.34' }];
        const err = new Error('not found') as NodeJS.ErrnoException;
        err.code = 'ENOTFOUND';
        throw err;
      },
      fetch: vi.fn(() => {
        throw new Error('fetch should not be called for unresolvable host');
      }) as unknown as typeof fetch,
    });
    expect(notFoundResult.verdict).toBe('broken');

    // Public hop redirects to metadata IP -> blocked before second fetch
    const requestedUrls: string[] = [];
    const redirectFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      expect(init?.redirect).toBe('manual');
      requestedUrls.push(url);
      if (url === 'https://public.example/start') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      throw new Error(`SSRF hop must never be fetched: ${url}`);
    });

    const redirectResult = await checkUrl('https://public.example/start', {
      fetch: redirectFetch as unknown as typeof fetch,
      lookup: async (hostname) => {
        if (hostname === 'public.example') return [{ address: '93.184.216.34' }];
        throw new Error(`Unexpected DNS lookup for ${hostname}`);
      },
    });
    expect(redirectResult.verdict).toBe('unverified');
    expect(redirectResult.error).toContain('not publicly routable');
    expect(requestedUrls).toEqual(['https://public.example/start']);

    // Direct private literal blocked
    expect(await checkUrlIsRoutable('http://[::ffff:127.0.0.1]/admin')).toBe('blocked');
  });

  it('supports --files subset while keeping anchors from other pages and rejects traversal', async () => {
    const dir = makeTempDir();
    writeFiles(dir, {
      'documentation.json': {
        name: 'Files Docs',
        navigation: {
          pages: [
            { title: 'Good', path: 'good' },
            { title: 'Bad', path: 'bad' },
          ],
        },
      },
      'good.mdx': '[Valid anchor](/bad#real-heading)\n',
      'bad.mdx': '# Real Heading\n\n[Broken](/missing-only-in-bad)\n',
    });

    const filteredOut = captureOutput();
    const filteredCode = await runBrokenLinksCommand(dir, {
      files: 'good.mdx',
      json: true,
      log: filteredOut.log,
      error: filteredOut.error,
    });
    expect(filteredCode).toBe(0);
    const filteredReport = JSON.parse(filteredOut.logs.join('\n')) as BrokenLinksReport;
    expect(filteredReport.summary.filesChecked).toBe(1);
    expect(filteredReport.summary.byStatus.broken).toBe(0);

    // Traversal rejected with exit 2
    const traversalOut = captureOutput();
    const traversalCode = await runBrokenLinksCommand(dir, {
      files: '../escape.mdx',
      log: traversalOut.log,
      error: traversalOut.error,
    });
    expect(traversalCode).toBe(2);
    expect(traversalOut.errors.join('\n')).toMatch(/is outside/);

    // Missing workspace rejected with exit 2
    const missingOut = captureOutput();
    const missingCode = await runBrokenLinksCommand(path.join(dir, 'nope'), {
      log: missingOut.log,
      error: missingOut.error,
    });
    expect(missingCode).toBe(2);
  });
});

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main } from '../cli.js';
import { parseServerList } from '../setup/claude-code.js';

const SERVER_URL = 'https://api.documentation.ai/mcp';

describe('setup', () => {
  let home: string;
  let logSpy: ReturnType<typeof vi.spyOn>;
  const inHome = (file: string) => path.join(home, file);
  const readJson = (file: string) => JSON.parse(readFileSync(inHome(file), 'utf8'));

  function writeHomeFile(file: string, text: string): void {
    mkdirSync(path.dirname(inHome(file)), { recursive: true });
    writeFileSync(inHome(file), text);
  }

  /** A `claude` that notes every call but `--version` and answers with these shell lines. */
  function installClaude({ list = 'true', web = 'exit 1' }: { list?: string; web?: string }): void {
    writeHomeFile('bin/claude', `#!/bin/sh\n[ "$1" = --version ] && exit\necho "$*" >> "${inHome('calls')}"\ncase "$*" in\n*list*) ${list};;\n*--web*) ${web};;\nesac\n`);
    chmodSync(inHome('bin/claude'), 0o755);
  }
  const readClaudeCalls = () => readFileSync(inHome('calls'), 'utf8').trim().split('\n');

  async function runSetup(...args: string[]): Promise<{ code: number; result: any }> {
    const code = await main(['setup', ...args, '--json']);
    return { code, result: JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])) };
  }

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'dai-setup-'));
    mkdirSync(inHome('bin'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', `${inHome('bin')}:/usr/bin:/bin`);
    vi.stubEnv('CODEX_HOME', undefined);
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it('reads the servers Claude Code lists', () => {
    const output = [
      'Checking MCP server health…',
      '',
      `claude.ai Documentation.AI: ${SERVER_URL} - ✔ Connected`,
      'docs: https://api.documentationai.app/mcp (HTTP) - ✘ Failed to connect',
      'files: npx -y server-files - ✔ Connected',
    ].join('\n');
    expect(parseServerList(output)).toEqual([
      { name: 'claude.ai Documentation.AI', isOurs: true, isConnected: true },
      { name: 'docs', isOurs: true, isConnected: false },
      { name: 'files', isOurs: false, isConnected: true },
    ]);
  });

  it('leaves a connection Claude Code already has', async () => {
    installClaude({ list: `echo "claude.ai Documentation.AI: ${SERVER_URL} - ✔ Connected"` });
    const { code, result } = await runSetup('claude-code');
    expect(code).toBe(0);
    expect(result.apps[0]).toMatchObject({ app: 'claude-code', status: 'connected', steps: [] });
    expect(readClaudeCalls()).toEqual(['mcp list']);
  });

  it('only asks for the sign-in of a server that is not signed in', async () => {
    installClaude({ list: 'echo "my-docs: https://api.documentationai.app/mcp (HTTP) - ! Needs authentication"' });
    const { result } = await runSetup('claude-code');
    expect(result.apps[0].status).toBe('added');
    expect(result.apps[0].steps[0]).toContain('choose my-docs');
    expect(readClaudeCalls()).toEqual(['mcp list']);
  });

  it('adds the claude.ai connector, or the server where that is not possible', async () => {
    installClaude({ web: 'echo "Finish on https://claude.ai/connect/abc"' });
    const connector = await runSetup('claude-code');
    expect(connector.result.apps[0].status).toBe('action');
    expect(connector.result.apps[0].steps[0]).toContain('https://claude.ai/connect/abc ');

    installClaude({ list: 'echo "documentation-ai: https://documentation.ai/docs/_mcp (HTTP) - ✔ Connected"' });
    const server = await runSetup('claude-code');
    expect(server.result.apps[0].status).toBe('added');
    expect(readClaudeCalls().at(-1)).toBe(`mcp add --transport http --scope user documentation-ai-authoring ${SERVER_URL}`);
  });

  it('skips the connector with --mcp, and says when Claude Code is missing', async () => {
    installClaude({});
    await runSetup('claude-code', '--mcp');
    expect(readClaudeCalls()).toEqual(['mcp list', `mcp add --transport http --scope user documentation-ai ${SERVER_URL}`]);

    rmSync(inHome('bin/claude'));
    const { code, result } = await runSetup('claude-code');
    expect(code).toBe(2);
    expect(result).toMatchObject({ ok: false, apps: [{ status: 'failed' }] });
    expect(result.apps[0].detail).toContain('Install Claude Code first');
  });

  it('points Cursor to its plugin, and writes only our entry with --mcp', async () => {
    const plugin = await runSetup('cursor');
    expect(plugin.result.apps[0].steps[0]).toContain('https://cursor.com/marketplace/documentation-ai');
    expect(existsSync(inHome('.cursor/mcp.json'))).toBe(false);

    const existing = { mcpServers: { 'documentation-ai': { url: 'https://documentation.ai/docs/_mcp' } }, other: [1] };
    writeHomeFile('.cursor/mcp.json', JSON.stringify(existing, null, 4));
    await runSetup('cursor', '--mcp');
    expect(readJson('.cursor/mcp.json')).toEqual({
      mcpServers: { ...existing.mcpServers, 'documentation-ai-authoring': { url: SERVER_URL } },
      other: [1],
    });
    const written = readFileSync(inHome('.cursor/mcp.json'), 'utf8');
    expect(written).toContain('\n    "mcpServers"');

    const again = await runSetup('cursor', '--mcp');
    expect(again.result.apps[0].detail).toContain('Already in ~/.cursor/mcp.json');
    expect(readFileSync(inHome('.cursor/mcp.json'), 'utf8')).toBe(written);
  });

  it('never rewrites a configuration it can not read', async () => {
    for (const text of ['{\n  // mine\n  "mcpServers": {}\n}', '[]', '{"mcpServers": []}']) {
      writeHomeFile('.cursor/mcp.json', text);
      const { code, result } = await runSetup('cursor', '--mcp');
      expect(code).toBe(2);
      expect(result.apps[0].detail).toContain(SERVER_URL);
      expect(readFileSync(inHome('.cursor/mcp.json'), 'utf8')).toBe(text);
    }
  });

  it('adds the server to VS Code, which has no plugin', async () => {
    const { code, result } = await runSetup('vscode');
    expect(code).toBe(0);
    const [, file] = /to ~\/(.+mcp\.json)/.exec(result.apps[0].detail) ?? [];
    expect(readJson(file)).toEqual({ servers: { 'documentation-ai': { type: 'http', url: SERVER_URL } } });
  });

  it('never runs the Codex command that waits for a sign-in', async () => {
    expect((await runSetup('codex')).result.apps[0].steps[0]).toContain('https://chatgpt.com/plugins/');
    expect((await runSetup('codex', '--mcp')).result.apps[0].steps[0]).toContain(`codex mcp add documentation-ai --url ${SERVER_URL}`);
    writeHomeFile('.codex/config.toml', `[mcp_servers.docs]\nurl = "${SERVER_URL}"\n`);
    expect((await runSetup('codex')).result.apps[0].status).toBe('added');
  });

  it('sets up the apps it finds, or shows the ones on the web', async () => {
    expect((await runSetup()).result.apps.map(({ app }: { app: string }) => app)).toEqual(['claude', 'chatgpt']);
    mkdirSync(inHome('.cursor'));
    installClaude({});
    const { result } = await runSetup();
    expect(result.apps.map(({ app }: { app: string }) => app)).toEqual(['claude-code', 'cursor']);
    expect(result.nextMessage).toContain('https://documentation.ai/docs/setup.md');
  });

  it('rejects an app it does not know', async () => {
    const { code, result } = await runSetup('emacs');
    expect(code).toBe(2);
    expect(result).toEqual({ ok: false, error: expect.stringContaining('claude-code, cursor, codex, vscode, claude, chatgpt') });
  });
});

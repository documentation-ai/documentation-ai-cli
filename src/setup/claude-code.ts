import { stripVTControlCharacters } from 'node:util';

import { isCommandFound, runCommand } from '../utils/run-command.js';
import { MCP_SERVER_URL, SIGN_IN_STEP, mentionsMcpServer, pickServerName } from './mcp-server.js';
import type { SetupOptions, SetupResult } from './setup.types.js';

/** `claude mcp list` calls every server the person has, one of which can be slow. */
const COMMAND_TIMEOUT_MS = 60_000;

async function runClaude(args: string[]): Promise<string> {
  const { stdout } = await runCommand('claude', args, COMMAND_TIMEOUT_MS);
  return stripVTControlCharacters(stdout);
}

interface ClaudeServer {
  name: string;
  isOurs: boolean;
  isConnected: boolean;
}

/** Reads lines such as `documentation-ai: https://api.documentation.ai/mcp (HTTP) - ! Needs authentication`. */
export function parseServerList(output: string): ClaudeServer[] {
  return output.split('\n').flatMap((line) => {
    const [, name, address, status] = /^(.+?): (.+) - (.+)$/.exec(line.trim()) ?? [];
    return name ? [{ name, isOurs: mentionsMcpServer(address), isConnected: /\bConnected\b/.test(status) }] : [];
  });
}

const getSignInSteps = (serverName: string): string[] => [
  `Start a new Claude Code session, type /mcp, choose ${serverName} and select Authenticate`,
  SIGN_IN_STEP,
];

/** Adds the connector to the person's Claude account, which only some accounts and versions can do from a terminal. */
async function addConnector(): Promise<SetupResult | null> {
  let output: string;
  try {
    output = await runClaude(['mcp', 'add', '--web', 'documentation-ai', MCP_SERVER_URL]);
  } catch {
    return null;
  }
  const link = /https:\/\/claude\.ai\/\S+/.exec(output)?.[0];
  if (!link) return { status: 'connected', detail: output.trim(), steps: [] };
  return {
    status: 'action',
    steps: [`Open ${link} and connect Documentation.AI. Sign up there if you have no account`, 'Start a new Claude Code session'],
  };
}

export async function setUpClaudeCode({ useMcpServer }: SetupOptions): Promise<SetupResult> {
  if (!(await isCommandFound('claude'))) {
    throw new Error('The claude command is not on this computer. Install Claude Code first: https://claude.com/claude-code');
  }
  const servers = parseServerList(await runClaude(['mcp', 'list']));
  const ourServers = servers.filter(({ isOurs }) => isOurs);
  if (ourServers.some(({ isConnected }) => isConnected)) return { status: 'connected', steps: [] };
  if (ourServers.length > 0) return { status: 'added', steps: getSignInSteps(ourServers[0].name) };

  const connector = useMcpServer ? null : await addConnector();
  if (connector) return connector;

  const name = pickServerName(servers.map((server) => server.name));
  await runClaude(['mcp', 'add', '--transport', 'http', '--scope', 'user', name, MCP_SERVER_URL]);
  return { status: 'added', steps: getSignInSteps(name) };
}

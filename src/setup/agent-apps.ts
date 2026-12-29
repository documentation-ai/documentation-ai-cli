import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isCommandFound } from '../utils/run-command.js';
import { formatPath } from '../utils/terminal.js';
import { setUpClaudeCode } from './claude-code.js';
import { MCP_SERVER_URL, SIGN_IN_STEP, addMcpServerToConfig, findExistingSetup } from './mcp-server.js';
import type { AgentApp } from './setup.types.js';

const CLAUDE_CONNECTOR_URL = 'https://claude.ai/directory/connectors/documentation-ai';
const CHATGPT_PLUGIN_URL = 'https://chatgpt.com/plugins/plugin_asdk_app_6adb3cc1852881918af40a4c81a9c271';
const CURSOR_PLUGIN_URL = 'https://cursor.com/marketplace/documentation-ai';

const getCursorFolder = (): string => path.join(os.homedir(), '.cursor');

function getVsCodeUserFolder(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support/Code/User');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData/Roaming'), 'Code/User');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'Code/User');
}

/** Every app `dai setup` knows, by the name to type. */
export const AGENT_APPS: Record<string, AgentApp> = {
  'claude-code': {
    name: 'Claude Code',
    isFound: () => isCommandFound('claude'),
    setUp: setUpClaudeCode,
  },
  cursor: {
    name: 'Cursor (Grok Build)',
    isFound: () => existsSync(getCursorFolder()),
    setUp: ({ useMcpServer }) => {
      const userConfig = path.join(getCursorFolder(), 'mcp.json');
      const signInStep = "open Cursor's MCP settings and sign in to Documentation.AI. Sign up there if you have no account";
      const existingSetup = findExistingSetup([userConfig, path.resolve('.cursor/mcp.json')], signInStep);
      if (existingSetup) {
        const { detail } = existingSetup;
        return { ...existingSetup, detail: `${detail}. To use the official plugin instead, remove it there and install ${CURSOR_PLUGIN_URL}` };
      }
      if (useMcpServer) {
        const name = addMcpServerToConfig(userConfig, 'mcpServers', { url: MCP_SERVER_URL });
        return { status: 'added', detail: `Added ${name} to ${formatPath(userConfig)}`, steps: [`Next, ${signInStep}`] };
      }
      return {
        status: 'action',
        steps: [
          `Install the official plugin from ${CURSOR_PLUGIN_URL}, or type /add-plugin documentation-ai in a chat`,
          'Sign in when the agent first uses Documentation.AI. Sign up there if you have no account',
        ],
      };
    },
  },
  codex: {
    name: 'Codex',
    isFound: () => isCommandFound('codex'),
    setUp: ({ useMcpServer }) => {
      const config = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'config.toml');
      const existingSetup = findExistingSetup([config], 'run codex mcp login with the name it has there');
      if (existingSetup) return existingSetup;
      // Codex opens the browser and waits for the sign-in, so an agent that ran this would hang.
      if (useMcpServer) {
        return {
          status: 'action',
          steps: [`Run codex mcp add documentation-ai --url ${MCP_SERVER_URL} in a terminal, and sign in or sign up in the browser it opens`],
        };
      }
      return {
        status: 'action',
        steps: [
          `Install the official plugin from ${CHATGPT_PLUGIN_URL}, or type /plugins in Codex and search for Documentation.AI`,
          SIGN_IN_STEP,
        ],
      };
    },
  },
  vscode: {
    name: 'VS Code',
    isFound: () => existsSync(getVsCodeUserFolder()),
    setUp: () => {
      const userConfig = path.join(getVsCodeUserFolder(), 'mcp.json');
      const getSignInStep = (server: string) =>
        `run "MCP: List Servers" from the Command Palette, start ${server} and sign in. Sign up there if you have no account`;
      const existingSetup = findExistingSetup([userConfig, path.resolve('.vscode/mcp.json')], getSignInStep('Documentation.AI'));
      if (existingSetup) return existingSetup;
      const name = addMcpServerToConfig(userConfig, 'servers', { type: 'http', url: MCP_SERVER_URL });
      return { status: 'added', detail: `Added ${name} to ${formatPath(userConfig)}`, steps: [`Next, ${getSignInStep(name)}`] };
    },
  },
  claude: {
    name: 'Claude on the web, desktop and mobile',
    setUp: () => ({
      status: 'action',
      steps: [`Open ${CLAUDE_CONNECTOR_URL} and add the connector`, SIGN_IN_STEP],
    }),
  },
  chatgpt: {
    name: 'ChatGPT',
    setUp: () => ({
      status: 'action',
      steps: [
        `Install the official plugin from ${CHATGPT_PLUGIN_URL}`,
        SIGN_IN_STEP,
        'Start a new chat, type @ and choose Documentation.AI',
      ],
    }),
  },
};

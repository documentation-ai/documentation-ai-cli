import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { formatPath } from '../utils/terminal.js';
import { isObject } from '../validate/navigation.visitor.js';
import type { SetupResult } from './setup.types.js';

export const MCP_SERVER_URL = 'https://api.documentation.ai/mcp';
/** The second is the earlier address, which still works. */
const MCP_SERVER_URLS = [MCP_SERVER_URL, 'https://api.documentationai.app/mcp'];
/** Some people already use the first name for the server that searches our docs. */
const SERVER_NAMES = ['documentation-ai', 'documentation-ai-authoring'];
export const SIGN_IN_STEP = 'Sign in, or sign up if you have no account';

/** Whether a configuration or a list of servers has ours. The address tells, because people pick their own names. */
export const mentionsMcpServer = (text: string): boolean => MCP_SERVER_URLS.some((url) => text.includes(url));

export function pickServerName(takenNames: string[]): string {
  const name = SERVER_NAMES.find((candidate) => !takenNames.includes(candidate));
  if (!name) throw new Error(`Servers named ${SERVER_NAMES.join(' and ')} already exist, with other addresses. Rename one of them.`);
  return name;
}

/** The result for an app whose configuration has our server already. It doesn't say whether the person signed in. */
export function findExistingSetup(configFiles: string[], signInStep: string): SetupResult | undefined {
  const configFile = configFiles.find((file) => existsSync(file) && mentionsMcpServer(readFileSync(file, 'utf8')));
  if (!configFile) return undefined;
  return { status: 'added', detail: `Already in ${formatPath(configFile)}. If you signed in before, you are done`, steps: [signInStep] };
}

/** Adds our server to an app's JSON configuration, keeps everything else in it, and returns the name it got. */
export function addMcpServerToConfig(configFile: string, serversKey: string, server: object): string {
  const text = existsSync(configFile) ? readFileSync(configFile, 'utf8') : '';
  let config: unknown;
  try {
    config = text.trim() ? JSON.parse(text) : {};
  } catch {
    // Comments and trailing commas, which writing the file again would lose.
  }
  const servers = isObject(config) ? (config[serversKey] ?? {}) : undefined;
  if (!isObject(config) || !isObject(servers)) {
    throw new Error(
      `${formatPath(configFile)} is not plain JSON, so it was left as it is. Add this under "${serversKey}" yourself: ` +
        `"${SERVER_NAMES[0]}": ${JSON.stringify(server)}`,
    );
  }

  const name = pickServerName(Object.keys(servers));
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '  ';
  const updated = { ...config, [serversKey]: { ...servers, [name]: server } };
  mkdirSync(path.dirname(configFile), { recursive: true });
  writeFileSync(configFile, `${JSON.stringify(updated, null, indent)}\n`);
  return name;
}

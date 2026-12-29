import { CLI_NAME } from '../config/brand.js';
import { AGENT_APPS } from '../setup/agent-apps.js';
import { MCP_SERVER_URL } from '../setup/mcp-server.js';
import type { SetupOptions, SetupResult } from '../setup/setup.types.js';
import { getErrorMessage } from '../utils/errors.js';
import { TONE_SYMBOLS } from '../utils/report.js';
import { bold, dim, tone, withProgress, wrapText, type Tone } from '../utils/terminal.js';
import { EXIT_ERROR, EXIT_OK } from '../utils/workspace-files.js';

/** Where a connected agent continues: it creates the site and writes the first page. */
const SETUP_MESSAGE = 'Set up Documentation.AI for me. Follow the instructions at https://documentation.ai/docs/setup.md';
const INDENT = ' '.repeat(4);

const STATUS_LABELS: Record<SetupResult['status'], { tone: Tone; label: string }> = {
  connected: { tone: 'success', label: 'Connected' },
  added: { tone: 'info', label: 'Added, sign in to finish' },
  action: { tone: 'info', label: 'Your turn' },
  failed: { tone: 'error', label: 'Not connected' },
};

type AppResult = SetupResult & { app: string; name: string };

export interface SetupCommandOptions {
  mcp?: boolean;
  json?: boolean;
}

/** The apps on this computer, or without any the ones on the web, which need no install. */
async function findAppIds(): Promise<string[]> {
  const appIds = Object.keys(AGENT_APPS);
  const isFound = await Promise.all(appIds.map((id) => AGENT_APPS[id].isFound?.()));
  const foundIds = appIds.filter((_, index) => isFound[index]);
  return foundIds.length > 0 ? foundIds : appIds.filter((id) => !AGENT_APPS[id].isFound);
}

async function setUpApp(app: string, options: SetupOptions): Promise<AppResult> {
  const { name, setUp } = AGENT_APPS[app];
  try {
    return { app, name, ...(await setUp(options)) };
  } catch (error) {
    return { app, name, status: 'failed', detail: getErrorMessage(error), steps: [] };
  }
}

function renderResult({ name, status, detail, steps }: AppResult): string {
  const { tone: statusTone, label } = STATUS_LABELS[status];
  return [
    `  ${tone(TONE_SYMBOLS[statusTone], statusTone)} ${bold(name)}  ${dim(label)}`,
    ...(detail ? [`${INDENT}${wrapText(detail, INDENT)}`] : []),
    ...steps.map((step, index) => `${INDENT}${index + 1}. ${wrapText(step, `${INDENT}   `)}`),
    '',
  ].join('\n');
}

function printResults(results: AppResult[], isAppNamed: boolean): void {
  console.log(`\n${results.map(renderResult).join('\n')}`);
  if (results.some(({ status }) => status !== 'failed')) {
    console.log(`  ${dim('Then paste this into the app, and it creates your site and first page:')}\n  ${SETUP_MESSAGE}\n`);
  }
  if (!isAppNamed) console.log(`  ${dim(`One app only: ${CLI_NAME} setup <${Object.keys(AGENT_APPS).join('|')}>`)}\n`);
}

/** Connects agents to Documentation.AI. It never asks a question, and leaves the sign-in to the person. */
export async function runSetupCommand(app: string | undefined, { mcp = false, json = false }: SetupCommandOptions = {}): Promise<number> {
  if (app !== undefined && !Object.hasOwn(AGENT_APPS, app)) {
    const message = `Unknown app "${app}". Use ${Object.keys(AGENT_APPS).join(', ')}.`;
    if (json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    throw new Error(message);
  }

  const setUpApps = async () => {
    const appIds = app ? [app] : await findAppIds();
    return Promise.all(appIds.map((id) => setUpApp(id, { useMcpServer: mcp })));
  };
  const results = await (json ? setUpApps() : withProgress('Looking for your apps and their connections', setUpApps));
  const isOk = results.every(({ status }) => status !== 'failed');

  if (json) console.log(JSON.stringify({ ok: isOk, server: MCP_SERVER_URL, apps: results, nextMessage: SETUP_MESSAGE }, null, 2));
  else printResults(results, app !== undefined);
  return isOk ? EXIT_OK : EXIT_ERROR;
}

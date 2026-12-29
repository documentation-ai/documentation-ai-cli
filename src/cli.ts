import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import { runBrokenLinksCommand } from './commands/broken-links.js';
import { runDevCommand } from './commands/dev.js';
import { runLintCommand } from './commands/lint.js';
import { runSetupCommand } from './commands/setup.js';
import { runUpdateCommand } from './commands/update.js';
import { runValidateCommand } from './commands/validate.js';
import { runVersionCommand } from './commands/version.js';
import { CLI_NAME } from './config/brand.js';
import { AGENT_APPS } from './setup/agent-apps.js';
import { getErrorMessage } from './utils/errors.js';
import { EXIT_ERROR, EXIT_OK } from './utils/exit-codes.js';
import { printCommandHelp, printHelp } from './utils/help.js';
import { printError } from './utils/terminal.js';

interface OptionBase {
  short?: string;
  description: string;
}
interface FlagOption extends OptionBase {
  type: 'boolean';
}
interface ValueOption extends OptionBase {
  type: 'string';
  /** What the value is, as shown in the help. */
  value: string;
  multiple?: boolean;
}
export type CommandOption = FlagOption | ValueOption;

/** The values `parseArgs` read, by option name. Which are strings follows from the command's options. */
type OptionValues = Record<string, any>;

export interface Command {
  summary: string;
  /** What the command takes besides options, as shown in the help. */
  argument?: string;
  options: Record<string, CommandOption>;
  run: (argument: string | undefined, values: OptionValues) => number | Promise<number>;
}

const FILES_OPTION: CommandOption = {
  type: 'string', value: 'paths', multiple: true, description: 'Only these files; repeat it or separate them with commas',
};
const JSON_OPTION: CommandOption = { type: 'boolean', description: 'Print the result as JSON' };

const COMMANDS: Record<string, Command> = {
  dev: {
    summary: 'Preview your documentation on this computer, live as you edit',
    argument: 'folder',
    options: {
      port: { type: 'string', short: 'p', value: 'number', description: 'Port to use, or the next free one (default: 3000)' },
      host: { type: 'boolean', description: 'Let other devices on your network open the preview' },
      'no-open': { type: 'boolean', description: 'Do not open the browser' },
      'preview-app': { type: 'string', value: 'folder', description: 'Use a preview app you built yourself' },
    },
    run: (directory, values) =>
      runDevCommand(directory, {
        port: parsePort(values.port),
        host: values.host,
        noOpen: values['no-open'],
        previewAppPath: values['preview-app'],
      }),
  },
  validate: {
    summary: 'Find what would break when you publish: configuration, pages and API specs',
    argument: 'folder',
    options: {
      files: FILES_OPTION,
      'skip-specs': { type: 'boolean', description: 'Do not check OpenAPI, AsyncAPI and GraphQL specs' },
      strict: { type: 'boolean', description: 'Fail on warnings too' },
      json: JSON_OPTION,
    },
    run: (directory, { 'skip-specs': skipSpecs, ...values }) => runValidateCommand(directory, { ...values, skipSpecs }),
  },
  'broken-links': {
    summary: 'Find links, anchors and images that lead nowhere',
    argument: 'folder',
    options: {
      files: FILES_OPTION,
      'check-external': { type: 'boolean', description: 'Also open links to other websites' },
      'skip-anchors': { type: 'boolean', description: 'Do not check #heading links' },
      'links-to': { type: 'string', value: 'page[#heading]', description: 'List every link to this page instead' },
      strict: { type: 'boolean', description: 'Fail on links that could not be checked too' },
      json: JSON_OPTION,
    },
    run: (directory, { 'check-external': checkExternal, 'skip-anchors': skipAnchors, 'links-to': linksTo, ...values }) =>
      runBrokenLinksCommand(directory, { ...values, checkExternal, skipAnchors, linksTo }),
  },
  lint: {
    summary: 'Check your writing for spelling and style with Vale',
    argument: 'folder',
    options: {
      files: FILES_OPTION,
      'min-severity': { type: 'string', value: 'level', description: 'Show from suggestion, warning or error (default: suggestion)' },
      'fail-on': { type: 'string', value: 'level', description: 'Fail from suggestion, warning or error (default: error)' },
      offline: { type: 'boolean', description: 'Do not download the Vale packages your configuration names' },
      json: JSON_OPTION,
    },
    run: (directory, { 'min-severity': minSeverity, 'fail-on': failOn, ...values }) =>
      runLintCommand(directory, { ...values, minSeverity, failOn }),
  },
  setup: {
    summary: 'Connect Claude, ChatGPT, Codex, Cursor or VS Code to Documentation.AI',
    argument: Object.keys(AGENT_APPS).join('|'),
    options: {
      mcp: { type: 'boolean', description: 'Add the MCP server instead of the official plugin or connector' },
      json: JSON_OPTION,
    },
    run: (app, values) => runSetupCommand(app, values),
  },
  update: {
    summary: `Update ${CLI_NAME} to the latest version`,
    options: {},
    run: () => runUpdateCommand(),
  },
  version: {
    summary: 'Show the installed version',
    options: {},
    run: () => runVersionCommand(),
  },
};

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port "${value}". Use a number from 1 to 65535.`);
  }
  return port;
}

/** Node's message for an unknown option goes on to explain `--`, which only hides the option that was mistyped. */
function readArgs(config: ParseArgsConfig): ReturnType<typeof parseArgs> {
  try {
    return parseArgs(config);
  } catch (error) {
    throw new Error(getErrorMessage(error).replace(/\. To specify a positional argument .*$/s, '.'));
  }
}

function parseCommandArgs(command: Command, args: string[]): { argument?: string; values: OptionValues } {
  const options: ParseArgsConfig['options'] = { help: { type: 'boolean', short: 'h' } };
  for (const [name, { type, short, ...rest }] of Object.entries(command.options)) {
    options[name] = { type, ...(short && { short }), multiple: 'multiple' in rest && rest.multiple };
  }
  const { values, positionals } = readArgs({ args, options, allowPositionals: true });
  const unexpected = positionals[command.argument ? 1 : 0];
  if (unexpected !== undefined) throw new Error(`Unexpected argument "${unexpected}".`);
  return { argument: positionals[0], values };
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [name, ...args] = argv;
  if (!name || name === 'help' || name === '-h' || name === '--help') {
    printHelp(COMMANDS);
    return EXIT_OK;
  }
  if (name === '-v' || name === '--version') return runVersionCommand();

  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    printError(`Unknown command "${name}".`, `See every command with ${CLI_NAME} --help`);
    return EXIT_ERROR;
  }

  try {
    const { argument, values } = parseCommandArgs(command, args);
    if (values.help) {
      printCommandHelp(name, command);
      return EXIT_OK;
    }
    return await command.run(argument, values);
  } catch (error) {
    printError(getErrorMessage(error), `See its options with ${CLI_NAME} ${name} --help`);
    return EXIT_ERROR;
  }
}

function isRunDirectly(): boolean {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isRunDirectly()) {
  const exitCode = await main();
  // Exits once everything printed has reached a slow reader, such as the next command of a pipe.
  process.stdout.write('', () => process.exit(exitCode));
}

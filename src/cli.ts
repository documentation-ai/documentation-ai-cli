import { parseArgs } from 'node:util';

import { runDevCommand } from './commands/dev.js';
import { runUpdateCommand } from './commands/update.js';
import { runVersionCommand } from './commands/version.js';
import { CLI_NAME } from './config/brand.js';

function printHelp(): void {
  console.log(`Usage: ${CLI_NAME} <command> [options]

Commands:
  dev [directory]   Start a local documentation preview server
  update            Update the ${CLI_NAME} CLI and cached preview client
  version           Show CLI and cached preview client versions

Global Options:
  -v, --version     Show CLI and cached preview client versions
  -h, --help        Show this help message

Dev Options:
  -p, --port <num>      Port to listen on (default: 3000)
  --host                Bind to 0.0.0.0 and print network URL
  --no-open             Do not open the browser automatically
  --local-client <dir>  Use a local preview client directory`);
}

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid --port value "${value}". Expected a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid --port value "${value}". Expected a number between 1 and 65535.`);
  }
  return parsed;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const first = argv[0];

  if (!first || first === '-h' || first === '--help') {
    printHelp();
    return 0;
  }

  if (first === '-v' || first === '--version' || first === 'version') {
    return runVersionCommand();
  }

  if (first === 'update') {
    const rest = argv.slice(1);
    if (rest.includes('-h') || rest.includes('--help')) {
      printHelp();
      return 0;
    }
    return runUpdateCommand();
  }

  if (first === 'dev') {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: argv.slice(1),
        allowPositionals: true,
        strict: true,
        options: {
          port: { type: 'string', short: 'p' },
          host: { type: 'boolean', default: false },
          'no-open': { type: 'boolean', default: false },
          'local-client': { type: 'string' },
          help: { type: 'boolean', short: 'h', default: false },
        },
      });
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }

    if (parsed.values.help) {
      printHelp();
      return 0;
    }

    let port: number | undefined;
    try {
      port = parsePort(typeof parsed.values.port === 'string' ? parsed.values.port : undefined);
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }

    const directory = parsed.positionals[0];
    const localClient =
      typeof parsed.values['local-client'] === 'string'
        ? parsed.values['local-client']
        : undefined;

    return runDevCommand(directory, {
      port,
      host: Boolean(parsed.values.host),
      noOpen: Boolean(parsed.values['no-open']),
      localClient,
    });
  }

  console.error(`Unknown command "${first}". Run \`${CLI_NAME} --help\` for usage.`);
  return 1;
}

const exitCode = await main();
if (exitCode !== 0) {
  process.exit(exitCode);
}

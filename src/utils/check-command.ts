import type { DocumentationConfig } from '../validate/navigation.types.js';
import { parseConfig } from '../validate/navigation.visitor.js';
import { getErrorMessage } from './errors.js';
import { renderReport, type ReportCount, type ReportGroup } from './report.js';
import { printError, withProgress } from './terminal.js';
import { CONFIG_FILE, EXIT_ERROR, EXIT_FINDINGS, EXIT_OK, parseFilesFlag, readConfinedText, resolveDocsDirectory } from './workspace-files.js';

const OUTPUT_FORMATS = ['text', 'json'];
/** The exit code a shell expects from a program that each signal stopped. */
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/** What `validate`, `broken-links` and `lint` have in common. */
export interface CheckCommandOptions {
  files?: string | string[];
  format?: string;
  json?: boolean;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

export interface CheckContext {
  /** The documentation root, with links resolved. */
  docsDir: string;
  /** documentation.json as written. */
  configText: string;
  /** The files `--files` names, or null without it. */
  selectedFiles: Set<string> | null;
}

export interface CheckOutcome {
  isPassed: boolean;
  /** What `--json` prints. */
  payload: object;
  groups: ReportGroup[];
  counts: ReportCount[];
  successTitle: string;
  /** What was checked, such as "48 files". */
  scope: string;
}

/** Reads documentation.json for a check that can't do without it. */
export function parseSiteConfig(configText: string): DocumentationConfig {
  try {
    return parseConfig(configText);
  } catch {
    throw new Error('documentation.json can not be read. Run `dai validate` to see why.');
  }
}

function readCheckContext(directory: string | undefined, files: CheckCommandOptions['files']): CheckContext {
  const { docsDir, realDocsDir } = resolveDocsDirectory(directory);
  const configText = readConfinedText(realDocsDir, CONFIG_FILE);
  if (configText === null) throw new Error(`Unable to read ${CONFIG_FILE} in ${docsDir}`);
  return { docsDir: realDocsDir, configText, selectedFiles: parseFilesFlag(files, realDocsDir) };
}

type Signal = keyof typeof SIGNAL_EXIT_CODES;

const SIGNALS = Object.keys(SIGNAL_EXIT_CODES) as Signal[];

/** Without this a signal ends the process with no exit event, which removes temporary files and stops Vale. */
const exitOnSignal = (signal: Signal): void => process.exit(SIGNAL_EXIT_CODES[signal]);

/**
 * Runs a check and prints its result. Exits 0 when it passes, 1 when it finds something and 2 when it could not
 * run, which `--json` reports on stdout too, so a script can always read the output.
 */
export async function runCheckCommand(
  directory: string | undefined,
  options: CheckCommandOptions,
  progressLabel: string,
  check: (context: CheckContext) => Promise<CheckOutcome>,
): Promise<number> {
  const log = options.log ?? ((message: string) => console.log(message));
  const isJson = Boolean(options.json) || options.format === 'json';
  const printJson = (payload: object) => log(JSON.stringify(payload, null, 2));
  for (const signal of SIGNALS) process.once(signal, exitOnSignal);
  try {
    if (options.format !== undefined && !OUTPUT_FORMATS.includes(options.format)) {
      throw new Error(`Invalid --format "${options.format}". Use text or json.`);
    }
    if (options.json && options.format === 'text') throw new Error('Use --json or --format text, not both.');

    const context = readCheckContext(directory, options.files);
    const outcome = await (isJson ? check(context) : withProgress(progressLabel, () => check(context)));
    if (isJson) printJson(outcome.payload);
    else log(renderReport(outcome.groups, outcome.counts, outcome.successTitle, outcome.scope));
    return outcome.isPassed ? EXIT_OK : EXIT_FINDINGS;
  } catch (error) {
    const message = getErrorMessage(error);
    if (isJson) printJson({ ok: false, error: message });
    if (options.error) options.error(message);
    else printError(message);
    return EXIT_ERROR;
  } finally {
    for (const signal of SIGNALS) process.off(signal, exitOnSignal);
  }
}

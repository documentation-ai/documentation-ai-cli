// Ported from DocumentationAI-Backend/src/services/lint/runVale.ts.
/**
 * Runs the Vale program on pages of a documentation and reads what it printed.
 *
 * Vale runs as its own process with no environment, no global configuration
 * and a time limit, so nothing on the machine shapes the result and a rule
 * that never finishes cannot hold the caller.
 */

import { execFileSync, spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve as resolvePath } from 'node:path';
import type { LintSeverity, UnreadablePage } from './lint.types.js';
import { CUSTOM_CONFIG_FILE, type PreparedValeConfig } from './valeConfig.js';

const LINT_TIME_LIMIT_MS = 120_000;
const PACKAGE_DOWNLOAD_TIME_LIMIT_MS = 120_000;
/** A rule that matches every word of a large change prints hundreds of megabytes, all of which would be held in memory. */
const OUTPUT_MAX_BYTES = 20 * 1024 * 1024;
const UNREADABLE_VOCABULARY_PATTERN = /^error parsing regexp: (.+?) in `/;
/** Colour and cursor codes Vale prints while it downloads. */
const TERMINAL_CODES = /\u001b\[[0-9;]*[A-Za-z]/g;
const UNKNOWN_VERSION = 'unknown';
/** Vale found error-level alerts. The output is still a full report. */
const EXIT_ERRORS_FOUND = 1;
/** Vale could not read a page, or could not start at all. */
const EXIT_COULD_NOT_READ = 2;

/** The version the platform checks with. It is the one `@vvago/vale` is pinned to in package.json. */
export const PLATFORM_VALE_VERSION = '3.25.1';

const VALE_MISSING_MESSAGE =
  'Vale, the program that checks your writing, is not installed. Your package manager may have blocked its download. ' +
  'Install it with "brew install vale" (macOS), "choco install vale" (Windows) or from https://vale.sh/docs/install, then run this again.';

/** Vale did not produce a report: it is not installed, could not start, stopped on its own or ran out of time. */
export class ValeRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValeRunError';
  }
}

/** Vale ran and refused the configuration, or could not download a package it names: something its owner can fix. */
export class ValeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValeConfigError';
  }
}

interface ValeProgram {
  path: string;
  version: string;
}

let cachedDefaultProgram: ValeProgram | undefined;

function isExecutableFile(candidate: string): boolean {
  try {
    if (!existsSync(candidate) || !statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readBinaryVersion(binaryPath: string): string {
  try {
    const output = execFileSync(binaryPath, ['--version'], {
      env: {},
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5_000,
    }).toString('utf8');
    const match = output.match(/(\d+\.\d+\.\d+)/);
    return match ? match[1] : UNKNOWN_VERSION;
  } catch {
    return UNKNOWN_VERSION;
  }
}

function resolveValeFromPathEnv(): ValeProgram | null {
  const pathEnv = process.env.PATH;
  if (!pathEnv) return null;
  const binaryName = process.platform === 'win32' ? 'vale.exe' : 'vale';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, binaryName);
    if (!isExecutableFile(candidate)) continue;
    // A script that starts Vale, such as npm's, can't run without an environment, and gives no version.
    const version = readBinaryVersion(candidate);
    if (version !== UNKNOWN_VERSION) return { path: candidate, version };
  }
  return null;
}

function resolveValeFromPackage(): ValeProgram | null {
  try {
    const packageDirectory = dirname(createRequire(import.meta.url).resolve('@vvago/vale/package.json'));
    const binaryPath = join(packageDirectory, 'native', process.platform === 'win32' ? 'vale.exe' : 'vale');
    if (!isExecutableFile(binaryPath)) return null;
    const pkg = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8')) as { version?: string };
    return {
      path: binaryPath,
      version: pkg.version ?? readBinaryVersion(binaryPath),
    };
  } catch {
    return null;
  }
}

/**
 * Resolves Vale in order:
 * 1. `DAI_VALE_PATH` env var (must exist and be executable if set)
 * 2. `@vvago/vale` optional dependency `native/vale(.exe)`
 * 3. `vale(.exe)` on `PATH`
 */
function findValeProgram(): ValeProgram {
  const envOverride = process.env.DAI_VALE_PATH;
  if (envOverride !== undefined && envOverride.trim() !== '') {
    const candidate = resolvePath(envOverride.trim());
    if (!isExecutableFile(candidate)) {
      throw new ValeRunError(`DAI_VALE_PATH does not point to an executable file: ${candidate}`);
    }
    return { path: candidate, version: readBinaryVersion(candidate) };
  }

  if (cachedDefaultProgram && isExecutableFile(cachedDefaultProgram.path)) {
    return cachedDefaultProgram;
  }

  const fromPackage = resolveValeFromPackage();
  if (fromPackage) {
    cachedDefaultProgram = fromPackage;
    return fromPackage;
  }

  const fromPath = resolveValeFromPathEnv();
  if (fromPath) {
    cachedDefaultProgram = fromPath;
    return fromPath;
  }

  throw new ValeRunError(VALE_MISSING_MESSAGE);
}

export function readValeVersion(): string {
  return findValeProgram().version;
}

/** One alert as Vale prints it with `--output=JSON`. */
export interface ValeAlert {
  Check: string;
  Line: number;
  /** First and last column of the match, 1-indexed, both inclusive. */
  Span: [number, number];
  Severity: LintSeverity;
  Message: string;
  Match: string;
}

/** What Vale prints on its error stream for something it could not read. */
interface ValeReadError {
  Path?: string;
  Text: string;
  Code: string;
}

export interface ValeOutput {
  alertsByPath: Record<string, ValeAlert[]>;
  unreadablePages: UnreadablePage[];
}

interface ValeProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function runValeProcess(args: string[], workingDirectory: string, timeLimitMs: number): Promise<ValeProcessResult> {
  const program = findValeProgram();
  return new Promise((resolve, reject) => {
    const vale = spawn(program.path, args, {
      cwd: workingDirectory,
      env: {},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stopVale = () => vale.kill('SIGKILL');
    process.once('exit', stopVale);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timeLimit = setTimeout(() => {
      vale.kill('SIGKILL');
      reject(new ValeRunError(`Vale did not finish within ${timeLimitMs / 1000} seconds`));
    }, timeLimitMs);

    let outputBytes = 0;
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > OUTPUT_MAX_BYTES) {
        vale.kill('SIGKILL');
        clearTimeout(timeLimit);
        reject(new ValeConfigError('Linting found more output than can be reported in a single run'));
        return;
      }
      chunks.push(chunk);
    };

    vale.stdout.on('data', collect(stdout));
    vale.stderr.on('data', collect(stderr));
    vale.on('error', (error) => {
      clearTimeout(timeLimit);
      reject(new ValeRunError(`Vale could not start: ${error.message}`));
    });
    vale.on('close', (exitCode) => {
      process.off('exit', stopVale);
      clearTimeout(timeLimit);
      resolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

/** Vale prints one JSON object per thing it could not read, one after another. */
function readValeErrors(stderr: string): ValeReadError[] {
  return stderr
    .trim()
    .split(/\n(?=\{)/)
    .filter(Boolean)
    .map((block) => JSON.parse(block) as ValeReadError);
}

/** The last line Vale printed that says something, which is where it gives its reason. */
function readLastLine(output: string): string {
  const lines = output
    .replace(TERMINAL_CODES, '')
    .split(/[\r\n]+/)
    .map((line) => line.trim());
  return lines.filter((line) => line && !line.startsWith('Execution stopped')).at(-1) ?? '';
}

/**
 * Vale's words for a configuration it refused, traceable to a file. It names
 * the rule or file it stopped on, except for the vocabulary: every line of
 * accept.txt and reject.txt is a pattern, Vale joins them all into one, and on
 * a line it cannot read (`C++`) it prints that whole pattern and no file.
 */
function describeConfigError({ Path, Text }: ValeReadError): string {
  const unreadablePattern = Text.match(UNREADABLE_VOCABULARY_PATTERN);
  if (!Path && unreadablePattern) {
    return `A line in accept.txt or reject.txt is not a valid pattern (${unreadablePattern[1]}). Write a special character with a backslash, as in C\\+\\+`;
  }
  return Path ? `${Path}: ${Text}` : Text;
}

/** Vale names files by their path in the work folder; the caller knows them by their path below it. */
function withoutWorkDirectory(text: string, configPath: string): string {
  return text.replaceAll(`${dirname(configPath)}/`, '');
}

/**
 * Downloads the packages a configuration names from Vale's registry into its
 * styles folder, as `vale sync` does. Nothing happens for a configuration
 * that names none.
 */
export async function downloadRegistryPackages(
  config: PreparedValeConfig,
  options: { offline?: boolean } = {},
): Promise<void> {
  if (!config.namesRegistryPackages) return;
  if (options.offline) {
    throw new ValeConfigError(
      `${CUSTOM_CONFIG_FILE} declares registry Packages, which cannot be downloaded in --offline mode`,
    );
  }

  const { exitCode, stdout, stderr } = await runValeProcess(
    [`--config=${config.configPath}`, '--no-global', '--no-color', 'sync'],
    config.packageDownloadDirectory,
    PACKAGE_DOWNLOAD_TIME_LIMIT_MS,
  );
  if (exitCode !== 0) {
    throw new ValeConfigError(
      `The packages in ${CUSTOM_CONFIG_FILE} could not be downloaded: ${withoutWorkDirectory(readLastLine(`${stdout}\n${stderr}`), config.configPath)}`,
    );
  }
}

function readAlerts(stdout: string, stderr: string): ValeOutput['alertsByPath'] {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new ValeRunError(`Vale stopped without a report: ${readLastLine(`${stdout}\n${stderr}`) || 'it printed nothing'}`);
  }
}

/** Lints the pages folder of the configuration, which holds copies of these pages at their own paths. */
export async function runVale(
  { configPath, pagesDirectory }: PreparedValeConfig,
  pagePaths: string[],
): Promise<ValeOutput> {
  if (pagePaths.length === 0) return { alertsByPath: {}, unreadablePages: [] };

  const { exitCode, stdout, stderr } = await runValeProcess(
    // The folder, not each page: a command line has no room for the pages of a large site.
    [`--config=${configPath}`, '--no-global', '--no-color', '--output=JSON', '.'],
    pagesDirectory,
    LINT_TIME_LIMIT_MS,
  );

  if (exitCode !== 0 && exitCode !== EXIT_ERRORS_FOUND && exitCode !== EXIT_COULD_NOT_READ) {
    throw new ValeRunError(`Vale stopped with exit code ${exitCode}: ${stderr.trim()}`);
  }
  if (exitCode !== EXIT_COULD_NOT_READ) {
    return { alertsByPath: readAlerts(stdout, stderr), unreadablePages: [] };
  }

  // Anything Vale could not put into its own error format is a failure to run at all.
  if (!stderr.trim().startsWith('{')) throw new ValeRunError(stderr.trim());

  const linted = new Set(pagePaths);
  const readErrors = readValeErrors(stderr);
  const configError = readErrors.find((error) => !error.Path || !linted.has(error.Path));
  if (configError) throw new ValeConfigError(withoutWorkDirectory(describeConfigError(configError), configPath));

  return {
    alertsByPath: stdout.trim() ? readAlerts(stdout, stderr) : {},
    unreadablePages: readErrors.map((error) => ({ path: error.Path as string, reason: error.Text })),
  };
}

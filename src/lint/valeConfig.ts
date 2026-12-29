// Ported from DocumentationAI-Backend/src/services/lint/valeConfig.ts.
/**
 * Decides which configuration a documentation is linted with, and refuses one
 * that would make Vale read or run anything outside the documentation.
 *
 * Vale is a native program here: it opens the files, starts the programs and
 * calls the addresses its configuration names. A workspace's `.vale.ini` and
 * the rules in its styles folder are therefore never handed directly to Vale.
 * Linting reads them, keeps what it allows, and writes its own configuration
 * and rules from them in a temporary folder, where downloaded packages land
 * too, never in the documentation.
 */

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  type Stats,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { leavesWorkspace } from '../utils/workspace-files.js';
import {
  DEFAULT_ACCEPTED_WORDS,
  DEFAULT_VOCABULARY_PATH_SEGMENTS,
  PROJECT_VOCABULARY_DIRECTORY,
  defaultValeConfig,
} from './defaultConfig.js';

export const CUSTOM_CONFIG_FILE = '.vale.ini';

/** Formats Vale reads by itself. Any other format makes it start another program. */
const FORMATS_VALE_READS_ITSELF = new Set(['md', 'mdx', 'html', 'txt']);
const STYLES_FOLDER_ENTRY_LIMIT = 5000;
/** The section that maps one file extension to another format. Vale knows it in this spelling only. */
const FORMATS_SECTION = 'formats';
const FILE_EXTENSION = /^[A-Za-z0-9]+$/;
const RULE_FILE = /\.ya?ml$/;
const SCRIPT_FILE_ENDING = '.tengo';
/** Vale merges every configuration file in this folder of the styles folder into the one it was given. */
const PACKAGE_CONFIG_FOLDER = '.vale-config';

/** Style, package and vocabulary names: a name, never a path or a link. */
const NAME_PATTERN = '[A-Za-z0-9_-]+';
const NAME_LIST = new RegExp(`^(${NAME_PATTERN}([ \\t]*,[ \\t]*${NAME_PATTERN})*)?$`);
const SCOPES = /^[A-Za-z0-9_.-]+([ \t]*,[ \t]*[A-Za-z0-9_.-]+)*$/;
const ALERT_LEVEL = /^(suggestion|warning|error)$/;
const RULE_SWITCH = /^(YES|NO|suggestion|warning|error)$/;
/** A single rule switched on, off or to a level: `Style.Rule = NO`. */
const RULE_KEY = new RegExp(`^${NAME_PATTERN}\\.${NAME_PATTERN}$`);
/** Text Vale takes as it is, such as a regular expression. */
const ANY_TEXT = /^.*$/;

/**
 * Every key Linting passes on to Vale, with what its value may be. Vale reads
 * keys in exactly this spelling and ignores any other, except the ones that
 * reach outside the documentation (NLPEndpoint, Transform), so a key that is
 * not listed here is refused.
 */
const ALLOWED_KEYS = new Map<string, RegExp>(
  Object.entries({
    StylesPath: ANY_TEXT,
    MinAlertLevel: ALERT_LEVEL,
    Packages: NAME_LIST,
    Vocab: NAME_LIST,
    IgnoredScopes: SCOPES,
    SkippedScopes: SCOPES,
    IgnoredClasses: SCOPES,
    WordTemplate: ANY_TEXT,
    BasedOnStyles: NAME_LIST,
    BlockIgnores: ANY_TEXT,
    TokenIgnores: ANY_TEXT,
    CommentDelimiters: ANY_TEXT,
    Lang: /^[A-Za-z_-]+$/,
  }),
);
/** Keys whose value Vale takes as written, quotes and all. */
const KEYS_WRITTEN_AS_GIVEN = new Set(['WordTemplate', 'BlockIgnores', 'TokenIgnores', 'CommentDelimiters']);
/** Keys of a rule that name files or folders Vale then reads. */
const RULE_KEYS_NAMING_FILES = new Set(['dicpath', 'dic', 'aff', 'ignore', 'dictionaries']);

/** The documentation's own configuration asks for something Linting does not allow. */
export class UnsafeValeConfigError extends Error {
  constructor(reason: string) {
    super(`${CUSTOM_CONFIG_FILE} cannot be used: ${reason}`);
    this.name = 'UnsafeValeConfigError';
  }
}

export interface PreparedValeConfig {
  configPath: string;
  /**
   * An empty folder to download packages from. Where Vale runs, it takes a
   * package name for a local folder of that name, which no check has seen.
   */
  packageDownloadDirectory: string;
  /**
   * Where Vale lints: a folder for copies of the pages and nothing else. A rule
   * can name a file by a relative path, which Vale looks up from where it runs,
   * so that must never be the documentation itself.
   */
  pagesDirectory: string;
  /** The configuration names packages from Vale's registry, which have to be downloaded before linting. */
  namesRegistryPackages: boolean;
  /** Removes whatever was written to prepare the configuration. */
  dispose: () => void;
}

interface CustomConfigFacts {
  /** Every entry of the configuration, checked. */
  entries: ConfigEntry[];
  /** Relative to the documentation; undefined when the configuration sets none. */
  stylesPath: string | undefined;
  namesRegistryPackages: boolean;
}

function isSymlink(filePath: string): boolean {
  try {
    return lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function isRegularFile(path: string): boolean {
  return existsSync(path) && lstatSync(path).isFile();
}

interface ConfigEntry {
  /** Empty for the keys above the first section. */
  section: string;
  key: string;
  value: string;
}

/**
 * Reads a configuration the way Vale's own reader splits it: a key ends at the
 * first `=` or `:`, a comment starts at ` #` or ` ;`. A line that is neither a
 * comment, a section nor a key is refused, as is a value that runs on into the
 * next line, so nothing reaches Vale that was not read here first.
 */
export function readConfigEntries(config: string): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  let section = '';
  for (const rawLine of config.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sectionName = line.match(/^\[([^\]]+)\]$/);
    if (sectionName) {
      section = sectionName[1].trim();
      continue;
    }
    const separator = line.search(/[=:]/);
    if (separator <= 0) throw new UnsafeValeConfigError(`the line "${line}" cannot be read`);
    const value = line.slice(separator + 1).replace(/\s[#;].*$/, '').trim();
    if (value.endsWith('\\') || value.startsWith('`') || value.includes('"""')) {
      throw new UnsafeValeConfigError(`the value of ${line.slice(0, separator).trim()} must be written on one line`);
    }
    entries.push({ section, key: line.slice(0, separator).trim(), value });
  }
  return entries;
}

function withoutQuotes(value: string): string {
  return value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

/** The entry as it is passed on to Vale, or an error naming what Linting does not allow in it. */
function checkConfigEntry({ section, key, value }: ConfigEntry): ConfigEntry {
  if (section === FORMATS_SECTION) {
    const format = withoutQuotes(value).toLowerCase();
    if (!FILE_EXTENSION.test(key) || !FORMATS_VALE_READS_ITSELF.has(format)) {
      throw new UnsafeValeConfigError(`[formats] cannot map "${key}" to "${value}"`);
    }
    return { section, key, value: format };
  }
  const allowedValue = RULE_KEY.test(key) ? RULE_SWITCH : ALLOWED_KEYS.get(key);
  if (!allowedValue) throw new UnsafeValeConfigError(`${key} is not supported`);
  const plainValue = withoutQuotes(value);
  if (!allowedValue.test(plainValue)) {
    throw new UnsafeValeConfigError(
      key === 'Packages' ? `Packages accepts package names only, not "${plainValue}"` : `${key} cannot be "${plainValue}"`,
    );
  }
  return { section, key, value: KEYS_WRITTEN_AS_GIVEN.has(key) ? value : plainValue };
}

/**
 * Checks every entry of the documentation's configuration, and throws when one
 * names anything outside the documentation, another program or another machine.
 */
function checkCustomConfig(config: string): CustomConfigFacts {
  const entries = readConfigEntries(config).map(checkConfigEntry);
  const stylesPath = entries.filter((entry) => entry.key === 'StylesPath').at(-1)?.value;
  if (stylesPath !== undefined && leavesWorkspace(stylesPath)) {
    throw new UnsafeValeConfigError('StylesPath must be a folder inside the documentation, written as a relative path');
  }
  return {
    entries,
    stylesPath,
    namesRegistryPackages: entries.some((entry) => entry.key === 'Packages' && entry.value !== ''),
  };
}

/**
 * The configuration Vale is given: the checked entries written out again, with
 * the styles folder pointed at `stylesDirectory`. Vale never reads the
 * documentation's own file, so it cannot read a line differently than the check did.
 */
function writeCheckedConfig(entries: ConfigEntry[], stylesDirectory: string): string {
  const lines = [`StylesPath = ${stylesDirectory}`];
  let section = '';
  for (const entry of entries) {
    if (entry.key === 'StylesPath') continue;
    if (entry.section !== section) {
      section = entry.section;
      lines.push('', `[${section}]`);
    }
    lines.push(`${entry.key} = ${entry.value}`);
  }
  return `${lines.join('\n')}\n`;
}

/** A rule's key as Vale's reader matches it: in any case, with letters that only look different taken as the same. */
function foldRuleKey(key: string): string {
  return key.normalize('NFKC').toLowerCase();
}

/**
 * Every value a rule gives where Vale expects a file or folder, at any depth:
 * Vale folds a YAML merge key (`<<`) into the rule, so a key that sits below
 * the top still counts.
 */
function listFilesRuleNames(rule: unknown): unknown[] {
  if (!rule || typeof rule !== 'object') return [];
  if (Array.isArray(rule)) return rule.flatMap(listFilesRuleNames);
  return Object.entries(rule).flatMap(([key, value]) =>
    namesFiles(foldRuleKey(key), value) ? [value].flat() : listFilesRuleNames(value),
  );
}

/** `script` holds either the script itself or the name of a script file, which Vale tells apart by its ending. */
function namesFiles(ruleKey: string, value: unknown): boolean {
  if (ruleKey === 'script') return typeof value !== 'string' || value.trim().endsWith(SCRIPT_FILE_ENDING);
  return RULE_KEYS_NAMING_FILES.has(ruleKey);
}

/** A file inside the styles folder, named in plain text. Anything else (a tagged or nested value) is not taken on trust. */
function isFileInsideStylesFolder(file: unknown): boolean {
  return typeof file === 'string' && !leavesWorkspace(file);
}

/**
 * A rule of the documentation as Vale is given it: parsed, checked for a
 * dictionary or word list outside the styles folder, and written out again as
 * plain YAML. Vale never reads the documentation's own file, so its reader
 * cannot find in it what the check did not (a tag, another encoding, a merge key).
 */
function readCheckedRule(rulePath: string, ruleName: string): string {
  let rule: unknown;
  try {
    rule = parseYaml(readFileSync(rulePath, 'utf8'), { merge: true, logLevel: 'error' });
  } catch {
    throw new UnsafeValeConfigError(`the rule ${ruleName} is not valid YAML`);
  }
  if (!listFilesRuleNames(rule).every(isFileInsideStylesFolder)) {
    throw new UnsafeValeConfigError(`the rule ${ruleName} reads a file outside the styles folder`);
  }
  // Every text is written in quotes, so Vale cannot take `on`, `1_000` or `2001-01-01` for anything but text
  return stringifyYaml(rule, { defaultStringType: 'QUOTE_DOUBLE', aliasDuplicateObjects: false });
}

/**
 * Copies the documentation's styles folder for Vale to read, rules checked and
 * written out again, every other file as it is. Walks the folder without
 * following a link, since a link is how a folder inside the documentation
 * would reach files outside it.
 */
function copyCheckedStyles(ownStylesDirectory: string, stylesDirectory: string): void {
  const directoriesToCopy = [''];
  let entriesSeen = 0;
  while (directoriesToCopy.length > 0) {
    const directory = directoriesToCopy.pop() as string;
    mkdirSync(join(stylesDirectory, directory), { recursive: true });
    for (const entry of readdirSync(join(ownStylesDirectory, directory), { withFileTypes: true })) {
      entriesSeen += 1;
      if (entriesSeen > STYLES_FOLDER_ENTRY_LIMIT) {
        throw new UnsafeValeConfigError(`the styles folder holds more than ${STYLES_FOLDER_ENTRY_LIMIT} files`);
      }
      const entryPath = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new UnsafeValeConfigError(`the styles folder contains a link, ${entry.name}`);
      }
      if (entry.isDirectory() && entry.name === PACKAGE_CONFIG_FOLDER) {
        throw new UnsafeValeConfigError(
          `the styles folder contains ${PACKAGE_CONFIG_FOLDER}, which holds more configuration; name the packages under Packages instead`,
        );
      }
      if (entry.isDirectory()) directoriesToCopy.push(entryPath);
      if (entry.isFile() && RULE_FILE.test(entry.name)) {
        writeFileSync(join(stylesDirectory, entryPath), readCheckedRule(join(ownStylesDirectory, entryPath), entry.name));
      } else if (entry.isFile()) {
        copyFileSync(join(ownStylesDirectory, entryPath), join(stylesDirectory, entryPath));
      }
    }
  }
}

/**
 * Whether a path of the documentation is what it says: neither it nor a folder
 * above it is a link to somewhere else.
 */
export function isReachedWithoutLink(documentationDirectory: string, relativePath: string): boolean {
  try {
    const realRoot = realpathSync(documentationDirectory);
    return !leavesWorkspace(relativePath) && realpathSync(join(realRoot, relativePath)) === join(realRoot, relativePath, '.');
  } catch {
    return false;
  }
}

interface WorkDirectory {
  stylesDirectory: string;
  configPath: string;
  packageDownloadDirectory: string;
  pagesDirectory: string;
  dispose: () => void;
}

/** A folder of its own for one run, outside the documentation: the configuration Vale reads, the styles folder it may write to, and the folders it runs in. */
function createWorkDirectory(): WorkDirectory {
  const workDirectory = mkdtempSync(join(tmpdir(), 'linting-'));
  const stylesDirectory = join(workDirectory, 'styles');
  const packageDownloadDirectory = join(workDirectory, 'download');
  // Vale refuses a styles folder that is not there, also when no style is read from it
  const pagesDirectory = join(workDirectory, 'pages');
  mkdirSync(stylesDirectory);
  mkdirSync(packageDownloadDirectory);
  mkdirSync(pagesDirectory);
  const removeWorkDirectory = () => rmSync(workDirectory, { recursive: true, force: true });
  // Also when the check is stopped before it is done.
  process.once('exit', removeWorkDirectory);
  return {
    stylesDirectory,
    configPath: join(workDirectory, CUSTOM_CONFIG_FILE),
    packageDownloadDirectory,
    pagesDirectory,
    dispose: () => {
      process.off('exit', removeWorkDirectory);
      removeWorkDirectory();
    },
  };
}

/**
 * Writes the documentation's configuration, checked, and copies its styles
 * into the work folder. Returns whether the configuration names registry packages.
 */
function writeCustomConfig(
  documentationDirectory: string,
  config: string,
  { stylesDirectory, configPath }: WorkDirectory,
): boolean {
  const { entries, stylesPath, namesRegistryPackages } = checkCustomConfig(config);
  const ownStylesDirectory = join(documentationDirectory, stylesPath ?? '');
  let stylesStat: Stats | null = null;
  if (stylesPath) {
    try {
      stylesStat = lstatSync(ownStylesDirectory);
    } catch {
      stylesStat = null;
    }
  }
  if (stylesPath && stylesStat) {
    if (stylesStat.isSymbolicLink()) {
      throw new UnsafeValeConfigError('StylesPath must not go through a link');
    }
    if (!stylesStat.isDirectory()) {
      throw new UnsafeValeConfigError('StylesPath must be a folder');
    }
    if (!isReachedWithoutLink(documentationDirectory, stylesPath)) {
      throw new UnsafeValeConfigError('StylesPath must not go through a link');
    }
    copyCheckedStyles(ownStylesDirectory, stylesDirectory);
  }
  createDefaultVocabularyFolder(stylesDirectory);
  writeFileSync(configPath, writeCheckedConfig(entries, stylesDirectory));
  return namesRegistryPackages;
}

/**
 * Lets a configuration name the DocumentationAI vocabulary before the
 * documentation has given it a word: Vale refuses a vocabulary whose folder is
 * missing. The folder gets no word of ours, because Vale holds every accepted
 * word to its exact casing unless the configuration turns `Vale.Terms` off.
 */
function createDefaultVocabularyFolder(stylesDirectory: string): void {
  let folder = stylesDirectory;
  for (const name of DEFAULT_VOCABULARY_PATH_SEGMENTS) {
    folder = join(folder, name);
    // A file of that name is the documentation's own, and Vale says what is wrong with it
    if (isRegularFile(folder)) return;
  }
  mkdirSync(folder, { recursive: true });
}

function readProjectVocabulary(documentationDirectory: string, fileName: string): string {
  const vocabularyPath = join(PROJECT_VOCABULARY_DIRECTORY, fileName);
  const filePath = join(documentationDirectory, vocabularyPath);
  const isOwnFile = isRegularFile(filePath) && isReachedWithoutLink(documentationDirectory, vocabularyPath);
  return isOwnFile ? readFileSync(filePath, 'utf8') : '';
}

/** Writes the default configuration, with the documentation's own accepted and rejected words, into the work folder. */
function writeDefaultConfig(documentationDirectory: string, { stylesDirectory, configPath }: WorkDirectory): void {
  const vocabularyDirectory = join(stylesDirectory, ...DEFAULT_VOCABULARY_PATH_SEGMENTS);
  mkdirSync(vocabularyDirectory, { recursive: true });
  writeFileSync(
    join(vocabularyDirectory, 'accept.txt'),
    `${DEFAULT_ACCEPTED_WORDS.join('\n')}\n${readProjectVocabulary(documentationDirectory, 'accept.txt')}`,
  );
  writeFileSync(join(vocabularyDirectory, 'reject.txt'), readProjectVocabulary(documentationDirectory, 'reject.txt'));
  writeFileSync(configPath, defaultValeConfig(stylesDirectory));
}

/**
 * The documentation's own `.vale.ini` when it has one, checked first; the
 * default configuration when it has none.
 */
export function prepareValeConfig(documentationDirectory: string): PreparedValeConfig {
  const customConfigPath = join(documentationDirectory, CUSTOM_CONFIG_FILE);
  if (isSymlink(customConfigPath)) {
    throw new UnsafeValeConfigError('cannot be a symbolic link');
  }
  const workDirectory = createWorkDirectory();
  const { configPath, packageDownloadDirectory, pagesDirectory, dispose } = workDirectory;
  try {
    if (!isRegularFile(customConfigPath)) {
      writeDefaultConfig(documentationDirectory, workDirectory);
      return { configPath, packageDownloadDirectory, pagesDirectory, namesRegistryPackages: false, dispose };
    }
    const namesRegistryPackages = writeCustomConfig(
      documentationDirectory,
      readFileSync(customConfigPath, 'utf8'),
      workDirectory,
    );
    return { configPath, packageDownloadDirectory, pagesDirectory, namesRegistryPackages, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_ERROR = 2;

export const CONFIG_FILE = 'documentation.json';

const SKIPPED_DIR_NAME = 'node_modules';
const SKIPPED_FILE_PATTERN = /(?:\.tmp|\.swp|\.swx|~)$/;

export const isWebAddress = (value: string): boolean => /^https?:\/\//i.test(value);

export const isMarkdownFile = (file: string): boolean => /\.mdx?$/i.test(file);

export interface ResolvedDocsDirectory {
  docsDir: string;
  realDocsDir: string;
}

function toPosixSegments(relPath: string): string[] {
  return relPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
}

/**
 * Returns true if a relative path attempts to leave the workspace via NUL bytes,
 * absolute paths, home directory expansion, Windows drive letters, or `..` segments.
 */
export function leavesWorkspace(relPath: string): boolean {
  if (relPath.includes('\0')) return true;
  const normalized = relPath.replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || path.win32.isAbsolute(relPath)) return true;
  if (normalized.startsWith('~')) return true;
  if (/^[A-Za-z]:/.test(relPath)) return true;
  return normalized.split('/').includes('..');
}

/** Where a file really is, or null when it does not exist or a link takes it out of the workspace. */
function resolveInsideWorkspace(rootDir: string, relPath: string): string | null {
  if (!relPath || leavesWorkspace(relPath)) return null;
  try {
    const realRoot = realpathSync(rootDir);
    const target = realpathSync(path.join(realRoot, ...toPosixSegments(relPath)));
    return target.startsWith(realRoot + path.sep) ? target : null;
  } catch {
    return null;
  }
}

export function resolveDocsDirectory(directory?: string): ResolvedDocsDirectory {
  const docsDir = path.resolve(directory ?? process.cwd());
  const docsStat = statSync(docsDir, { throwIfNoEntry: false });
  if (!docsStat) throw new Error(`Directory not found: ${docsDir}`);
  if (!docsStat.isDirectory()) throw new Error(`Not a directory: ${docsDir}`);

  const realDocsDir = realpathSync(docsDir);
  if (!existsSync(path.join(realDocsDir, CONFIG_FILE))) throw new Error(`No ${CONFIG_FILE} found in ${docsDir}`);
  if (!statConfinedFile(realDocsDir, CONFIG_FILE)?.isFile()) throw new Error(`${CONFIG_FILE} must be a file inside ${docsDir}`);
  return { docsDir, realDocsDir };
}

export function statConfinedFile(docsDir: string, relPath: string): Stats | null {
  const target = resolveInsideWorkspace(docsDir, relPath);
  return target ? statSync(target) : null;
}

export function readConfinedFile(docsDir: string, relPath: string): Buffer | null {
  const target = resolveInsideWorkspace(docsDir, relPath);
  return target && statSync(target).isFile() ? readFileSync(target) : null;
}

export const readConfinedText = (docsDir: string, relPath: string): string | null =>
  readConfinedFile(docsDir, relPath)?.toString('utf8') ?? null;

export function listWorkspaceFiles(
  docsDir: string,
  predicate?: (relPosixPath: string) => boolean,
): string[] {
  const realRoot = realpathSync(docsDir);
  const files: string[] = [];

  const walk = (absDir: string, relDir: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith('.')) continue;

      const relPosix = relDir ? `${relDir}/${name}` : name;
      const absPath = path.join(absDir, name);

      if (entry.isDirectory()) {
        if (name === SKIPPED_DIR_NAME) continue;
        walk(absPath, relPosix);
      } else if (entry.isFile() || (entry.isSymbolicLink() && statConfinedFile(realRoot, relPosix)?.isFile())) {
        if (SKIPPED_FILE_PATTERN.test(name)) continue;
        if (!predicate || predicate(relPosix)) {
          files.push(relPosix);
        }
      }
    }
  };

  walk(realRoot, '');
  return files.sort();
}

const PAGE_EXTENSIONS = ['', '.mdx', '.md'];

function findRequestedFile(requested: string, docsDir: string): string {
  const relPath = path.isAbsolute(requested) ? path.relative(docsDir, requested) : requested;
  if (leavesWorkspace(relPath)) throw new Error(`--files "${requested}" is outside ${docsDir}.`);

  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  const file = PAGE_EXTENSIONS.map((extension) => normalized + extension).find((candidate) =>
    statConfinedFile(docsDir, candidate)?.isFile(),
  );
  if (!file) throw new Error(`--files "${requested}" is not a file in ${docsDir}.`);
  return file;
}

/** The files `--files` names, relative to the documentation root, or null without the flag. A page may leave out its extension. */
export function parseFilesFlag(raw: string | string[] | undefined, docsDir: string): Set<string> | null {
  if (raw === undefined) return null;
  const requestedFiles = [raw].flat().flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);
  if (requestedFiles.length === 0) throw new Error('--files needs at least one file.');
  return new Set(requestedFiles.map((requested) => findRequestedFile(requested, docsDir)));
}

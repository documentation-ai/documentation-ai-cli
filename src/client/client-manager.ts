import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { PACKAGE_NAME, getCliVersion, getClientRoot, getPreviewAppPath } from '../config/brand.js';
import { getErrorMessage } from '../utils/errors.js';

const execFileAsync = promisify(execFile);

/** The preview app this package ships with. The path is relative to dist/cli.js, which holds this code. */
const CLIENT_ARCHIVE_PATH = fileURLToPath(new URL('../preview/preview.tar.gz', import.meta.url));
const UNPACK_DIR_PREFIX = '.unpack-';
const ABANDONED_UNPACK_AGE_MS = 60 * 60 * 1000;
const UNUSED_CLIENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface EnsureClientOptions {
  previewAppPath?: string;
  archivePath?: string;
  cliVersion?: string;
  env?: NodeJS.ProcessEnv;
}

const hasServerEntry = (dir: string): boolean => existsSync(path.join(dir, 'server.js'));

/** Deletes interrupted unpacks and the clients of other versions no preview has started from in a week. */
function removeStaleClients(clientRoot: string, currentDir: string): void {
  for (const entry of readdirSync(clientRoot, { withFileTypes: true })) {
    const entryPath = path.join(clientRoot, entry.name);
    if (!entry.isDirectory() || entryPath === currentDir) continue;
    const maxAgeMs = entry.name.startsWith(UNPACK_DIR_PREFIX) ? ABANDONED_UNPACK_AGE_MS : UNUSED_CLIENT_AGE_MS;
    try {
      if (Date.now() - statSync(entryPath).mtimeMs > maxAgeMs) {
        rmSync(entryPath, { recursive: true, force: true });
      }
    } catch {
      // Another dai process removed it first.
    }
  }
}

async function unpackClient(archivePath: string, clientDir: string): Promise<void> {
  const clientRoot = path.dirname(clientDir);
  mkdirSync(clientRoot, { recursive: true });
  const unpackDir = mkdtempSync(path.join(clientRoot, UNPACK_DIR_PREFIX));
  try {
    // Named without its folder, because GNU tar on Windows reads the `C:` of a full path as a host.
    await execFileAsync('tar', ['-xzf', path.basename(archivePath), '-C', unpackDir], {
      cwd: path.dirname(archivePath),
    });
    if (!hasServerEntry(unpackDir)) throw new Error('server.js is missing');

    // Another dai process may have unpacked the same version meanwhile; its copy is as good.
    if (!hasServerEntry(clientDir)) {
      rmSync(clientDir, { recursive: true, force: true });
      renameSync(unpackDir, clientDir);
    }
  } catch (error) {
    throw new Error(`Unable to unpack the preview app into ${clientRoot}: ${getErrorMessage(error)}`);
  } finally {
    rmSync(unpackDir, { recursive: true, force: true });
  }
}

/**
 * The folder with the preview app's server.js. The app ships compressed inside this package and is unpacked
 * once per version, outside the package, so updating the package never touches a running preview.
 */
export async function ensureClient(options: EnsureClientOptions = {}): Promise<string> {
  const env = options.env ?? process.env;
  const previewAppPath = options.previewAppPath ?? getPreviewAppPath(env);
  if (previewAppPath) {
    const localDir = path.resolve(previewAppPath);
    if (!hasServerEntry(localDir)) {
      throw new Error(`No preview app found at ${path.join(localDir, 'server.js')}.`);
    }
    return localDir;
  }

  const archivePath = options.archivePath ?? CLIENT_ARCHIVE_PATH;
  if (!existsSync(archivePath)) {
    throw new Error(`This installation is missing the preview app. Reinstall it: npm install -g ${PACKAGE_NAME}@latest`);
  }

  // The size tells a rebuilt archive of the same version apart.
  const clientName = `${options.cliVersion ?? getCliVersion()}-${statSync(archivePath).size}`;
  const clientDir = path.join(getClientRoot(env), clientName);
  if (!hasServerEntry(clientDir)) await unpackClient(archivePath, clientDir);

  // Marks the version as used, so removeStaleClients keeps it.
  utimesSync(clientDir, new Date(), new Date());
  removeStaleClients(getClientRoot(env), clientDir);
  return clientDir;
}

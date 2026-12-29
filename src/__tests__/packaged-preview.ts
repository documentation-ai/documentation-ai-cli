import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll } from 'vitest';

import { ensureClient } from '../client/client-manager.js';

const ARCHIVE_PATH = fileURLToPath(new URL('../../preview/preview.tar.gz', import.meta.url));

/** The checks read API specs with the generators in the preview app, which `npm run build:preview` makes. */
export const isPreviewBuilt = existsSync(ARCHIVE_PATH);

/** Gives the tests of a file the packaged preview app, which commands otherwise find beside dist/cli.js. */
export function usePackagedPreview(): void {
  if (!isPreviewBuilt) return;
  const home = mkdtempSync(path.join(os.tmpdir(), 'dai-test-home-'));
  beforeAll(async () => {
    process.env.DAI_HOME = home;
    process.env.DAI_LOCAL_CLIENT_PATH = await ensureClient({ archivePath: ARCHIVE_PATH });
  }, 60_000);
  afterAll(() => {
    delete process.env.DAI_HOME;
    delete process.env.DAI_LOCAL_CLIENT_PATH;
    rmSync(home, { recursive: true, force: true });
  });
}

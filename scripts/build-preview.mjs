// Packs the preview app `dai dev` starts, from the App repository next to this one (or DOCAI_APP_DIR),
// into preview/, which ships in the npm package: `npm run build:preview`.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const APP_DIR = path.resolve(process.env.DOCAI_APP_DIR ?? path.join(ROOT, '../DocumentationAI-App'));
export const PREVIEW_ARCHIVE = 'preview/preview.tar.gz';

export function buildPreview() {
  execFileSync(process.execPath, ['scripts/build-cli-client.mjs', path.join(ROOT, PREVIEW_ARCHIVE)], {
    cwd: APP_DIR,
    stdio: 'inherit',
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildPreview();

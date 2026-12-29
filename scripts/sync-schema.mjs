// Copies the documentation.json schema the platform publishes with: the one on the Backend's main branch.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BACKEND_DIR = path.resolve(ROOT, process.env.DOCAI_BACKEND_DIR ?? '../DocumentationAI-Backend');
const SOURCE = 'origin/main:src/helpers/navigation/config.schema.json';
const TARGET = path.join(ROOT, 'src/validate/config.schema.json');

const git = (...args) => execFileSync('git', args, { cwd: BACKEND_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

git('fetch', '--quiet', 'origin', 'main');
writeFileSync(TARGET, git('show', SOURCE));
console.log(`Copied ${SOURCE} to ${path.relative(ROOT, TARGET)}`);

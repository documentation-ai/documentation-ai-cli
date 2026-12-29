# Contributing

## Set up

You need Node.js 20 or later.

```sh
npm install
npm run build
node dist/cli.js validate ../my-docs
```

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Checks the types |
| `npm run build` | Builds `dist/`, which the tests run |
| `npm test` | Runs every test |
| `npm run build:preview` | Packs the preview app into `preview/` |
| `npm run sync:schema` | Copies the latest `documentation.json` schema from the platform |
| `npm run release` | Publishes to npm |

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/cli.ts` | Every command and its options |
| `src/commands/` | One file for each command |
| `src/broken-links/`, `src/lint/`, `src/validate/` | The rules of each check |
| `src/helpers/` | Reading pages and API specs, shared by the checks |
| `src/setup/` | The AI apps `dai setup` connects |
| `src/client/` | Unpacking the preview app |
| `src/utils/` | Terminal output, files and exit codes |

Files that start with `// Ported from` follow the platform's own rules. Change the original too, so the checks and publishing keep agreeing.

## The parts that need other repositories

The preview app and the schema come from Documentation.AI's private repositories, so only the team can run these. Everything else works without them.

| Command | Needs | Or set |
| --- | --- | --- |
| `npm run build:preview` | `../DocumentationAI-App` | `DOCAI_APP_DIR` |
| `npm run sync:schema` | `../DocumentationAI-Backend` | `DOCAI_BACKEND_DIR` |

Without `preview/`, `dai dev` needs `--preview-app <folder>`, and the tests that use the preview app are skipped.

## Release

1. Raise `version` in `package.json`, and merge it.
2. Commit everything here and in the App repository: the release stops otherwise.
3. Run `npm login` with an account that can publish `@documentation.ai`.
4. Run `npm run release -- --dry-run`, then `npm run release`.

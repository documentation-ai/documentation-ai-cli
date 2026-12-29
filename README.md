# dai

Preview and check your [Documentation.AI](https://documentation.ai) documentation from the terminal. Previews and checks run on your computer: no account, no cloud service.

## Install

You need Node.js 20 or later.

```sh
npm install -g @documentation.ai/cli
```

Then, in the folder with your `documentation.json`:

```sh
dai dev
```

| Command | What it does |
| --- | --- |
| `dai dev [folder]` | Previews your documentation in the browser, live as you edit |
| `dai validate [folder]` | Finds what would break when you publish: configuration, pages and API specs |
| `dai broken-links [folder]` | Finds links, anchors and images that lead nowhere |
| `dai lint [folder]` | Checks your writing for spelling and style with [Vale](https://vale.sh) |
| `dai setup [app]` | Connects Claude, ChatGPT, Codex, Cursor or VS Code to Documentation.AI |
| `dai update` | Updates `dai` to the latest version |
| `dai version` | Shows the installed version |

`dai <command> --help` lists the options of a command.

## Update

```sh
dai update
```

`npm update -g @documentation.ai/cli` does the same. `dai dev` tells you when a newer version is out, and never stops you from working on the one you have.

In a project that lists `dai` as a dependency, run `npm install @documentation.ai/cli@latest`. While the version starts with `0.`, npm's `npm update` does not move a project to the next minor version.

## Preview

Edits to pages, `documentation.json`, API specs, CSS and JavaScript show in the browser as you save. API pages are made the same way as on your live site.

| Option | Description |
| --- | --- |
| `-p, --port <number>` | Port to use, or the next free one (default: 3000) |
| `--host` | Let other devices on your network open the preview |
| `--no-open` | Do not open the browser |
| `--preview-app <folder>` | Use a preview app you built yourself |

**Images and other media.** The preview shows media from your folder, but publishing does not upload it. Add media to your Media Library in Documentation.AI and use the link it gives you. The preview lists the files your live site would be missing.

**Working offline.** The preview app is part of the package, so `dai dev` starts without an internet connection. An API spec that `documentation.json` links to by web address is downloaded while you are online, and its last copy is used when you are not. Images and embeds that your pages load from the web still need a connection.

## Checks

The checks follow the platform's own rules. An **error** is something that stops a publish, or is missing or broken on your live site. A **warning** is something you can publish with.

They check the pages your site publishes: those in the navigation, hidden pages and snippets. Use `--files` for any other file.

| Option | Commands | Description |
| --- | --- | --- |
| `--files <paths>` | all | Only these files; repeat it or separate them with commas |
| `--json` | all | Print the result as JSON |
| `--strict` | `validate`, `broken-links` | Fail on warnings, or on links that could not be checked, too |
| `--skip-specs` | `validate` | Do not check OpenAPI, AsyncAPI and GraphQL specs |
| `--check-external` | `broken-links` | Also open links to other websites |
| `--skip-anchors` | `broken-links` | Do not check `#heading` links |
| `--links-to <page[#heading]>` | `broken-links` | List every link to this page instead |
| `--min-severity <level>` | `lint` | Show from `suggestion`, `warning` or `error` (default: `suggestion`) |
| `--fail-on <level>` | `lint` | Fail from `suggestion`, `warning` or `error` (default: `error`) |
| `--offline` | `lint` | Do not download the Vale packages your configuration names |

`dai lint` uses the `.vale.ini` in your documentation, or Documentation.AI's default rules without one.

### In CI

| Exit code | Meaning |
| --- | --- |
| `0` | Passed |
| `1` | Found something to fix |
| `2` | Could not run, such as a missing folder or an unknown option |

With `--json`, every check prints `ok`, the `directory` it checked and a `summary`, and names a file as `file`. When it could not run, it prints `ok: false` and the `error`.

```sh
npx @documentation.ai/cli validate --json
```

## Connect your AI agent

`dai setup` connects the agents on your computer to Documentation.AI, so they can write, edit and publish your documentation. Name one to set up only that: `dai setup cursor`.

| App | Name | What it does |
| --- | --- | --- |
| Claude Code | `claude-code` | Adds the claude.ai connector, or the MCP server if your account or version can't add connectors from the terminal |
| Cursor (Grok Build) | `cursor` | Shows how to install the [official plugin](https://cursor.com/marketplace/documentation-ai) |
| Codex | `codex` | Shows how to install the [official plugin](https://chatgpt.com/plugins/plugin_asdk_app_6adb3cc1852881918af40a4c81a9c271) |
| VS Code | `vscode` | Adds the MCP server to your user configuration |
| Claude on the web, desktop and mobile | `claude` | Shows how to add the [official connector](https://claude.ai/directory/connectors/documentation-ai) |
| ChatGPT | `chatgpt` | Shows how to install the official plugin |

It leaves an existing connection as it is, and you sign in, or sign up, in the browser.

| Option | Description |
| --- | --- |
| `--mcp` | Add the MCP server instead of the official plugin or connector (Claude Code, Codex and Cursor) |
| `--json` | Print the result as JSON |

**For agents:** run `npx @documentation.ai/cli setup <app> --json` with the app you run in. It never asks a question. Pass the `steps` on to the person, and continue with [setup.md](https://documentation.ai/docs/setup.md) once they have signed in.

## Environment variables

| Variable | Description |
| --- | --- |
| `DAI_HOME` | Folder for the unpacked preview app and saved API specs (default: `~/.dai`) |
| `DAI_PREVIEW_APP_PATH` | Same as `--preview-app` |
| `DAI_NO_UPDATE_CHECK` | Set to `1` to never look for a newer version, as `CI` and `DO_NOT_TRACK=1` do |
| `DAI_VALE_PATH` | Vale program for `dai lint` to use |
| `NO_COLOR` | Set to `1` for output without colour |

## Contributing

See [CONTRIBUTING.md](https://github.com/documentation-ai/documentation-ai-cli/blob/main/CONTRIBUTING.md).

## License

MIT

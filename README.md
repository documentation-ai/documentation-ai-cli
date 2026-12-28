# dai

Local preview CLI for [Documentation.AI](https://documentation.ai).

## Requirements

- Node.js `>=20.0.0`

## Installation

```sh
npm install -g dai
```

## Usage

```sh
# Start a local preview server in the current directory
dai dev

# Preview a specific directory on a custom port
dai dev ./my-docs --port 3001 --no-open

# Expose the preview server on your local network
dai dev --host

# Update the CLI and cached preview client
dai update

# Print CLI and cached client versions
dai version
```

## Options

### `dai dev [directory]`

| Flag | Description |
| --- | --- |
| `-p, --port <number>` | Starting port for the local preview server (default: `3000`, probes up to `+20` if busy) |
| `--host` | Bind to `0.0.0.0` and display the local network URL |
| `--no-open` | Do not open a browser automatically |
| `--local-client <path>` | Use a local standalone preview client directory containing `server.js` |

## Environment Variables

| Variable | Description |
| --- | --- |
| `DAI_CDN_URL` | Override the preview client CDN base URL (default: `https://cli-cdn.documentation.ai`) |
| `DAI_HOME` | Override the CLI cache directory (default: `~/.dai`) |
| `DAI_CONFIG_DIR` | Override the CLI config directory (default: `~/.config/dai`) |
| `DAI_LOCAL_CLIENT_PATH` | Override the preview client directory path |
| `DAI_DISABLE_AUTOUPDATE` | Set to `1` to disable periodic npm update notifications |

## License

MIT

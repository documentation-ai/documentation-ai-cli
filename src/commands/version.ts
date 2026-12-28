import { getInstalledClientVersion } from '../client/client-manager.js';
import { CLI_NAME, getCliVersion } from '../config/brand.js';

export interface VersionCommandOptions {
  env?: NodeJS.ProcessEnv;
  cliVersion?: string;
  log?: (message: string) => void;
}

export function formatVersionOutput(options: {
  env?: NodeJS.ProcessEnv;
  cliVersion?: string;
} = {}): string {
  const cliVersion = options.cliVersion ?? getCliVersion();
  const clientVersion = getInstalledClientVersion(options.env) ?? 'not installed';
  return `${CLI_NAME} version ${cliVersion}\nclient version ${clientVersion}`;
}

export function runVersionCommand(options: VersionCommandOptions = {}): number {
  const log = options.log ?? ((msg: string) => console.log(msg));
  log(formatVersionOutput({ env: options.env, cliVersion: options.cliVersion }));
  return 0;
}

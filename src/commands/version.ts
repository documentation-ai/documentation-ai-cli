import { CLI_NAME, getCliVersion } from '../config/brand.js';

export function runVersionCommand(): number {
  console.log(`${CLI_NAME} ${getCliVersion()}`);
  return 0;
}

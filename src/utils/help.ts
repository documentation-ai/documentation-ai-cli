import type { Command, CommandOption } from '../cli.js';
import { CLI_NAME, getCliVersion } from '../config/brand.js';
import { accent, bold, dim, renderWordmark } from './terminal.js';

function printRows(rows: Array<[name: string, description: string]>): void {
  const width = Math.max(...rows.map(([name]) => name.length)) + 3;
  for (const [name, description] of rows) console.log(`    ${accent(name.padEnd(width))}${description}`);
}

const formatOption = (name: string, option: CommandOption): string =>
  `${option.short ? `-${option.short}, ` : ''}--${name}${option.type === 'string' ? ` <${option.value}>` : ''}`;

export function printHelp(commands: Record<string, Command>): void {
  console.log(`\n${renderWordmark().join('\n')}\n`);
  console.log(`  ${dim(`Write, check and preview your documentation from the terminal · v${getCliVersion()}`)}\n`);
  console.log(`  ${bold('Usage')}  ${CLI_NAME} <command> [argument] [options]\n`);
  printRows(Object.entries(commands).map(([name, { summary }]) => [name, summary]));
  console.log(`\n  ${dim(`Options of a command: ${CLI_NAME} <command> --help  ·  Documentation: https://documentation.ai/docs`)}\n`);
}

export function printCommandHelp(name: string, command: Command): void {
  const options = Object.entries(command.options);
  const usage = [CLI_NAME, name, command.argument && `[${command.argument}]`, options.length > 0 && '[options]'];
  console.log(`\n  ${command.summary}\n\n  ${bold('Usage')}  ${usage.filter(Boolean).join(' ')}\n`);
  if (options.length > 0) {
    printRows(options.map(([optionName, option]) => [formatOption(optionName, option), option.description]));
    console.log('');
  }
}

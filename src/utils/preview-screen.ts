import { CLI_NAME, getCliVersion } from '../config/brand.js';
import { accent, bold, dim, formatPath, renderPanel, tone, type Tone } from './terminal.js';

const RELOAD_LABELS: Record<string, string> = { content: 'page', config: 'site', asset: 'file' };

export interface PreviewDetails {
  localUrl: string;
  /** Where other devices open the preview, or null when only this computer can. */
  networkUrls: string[] | null;
  docsDir: string;
  startupMs: number;
}

const field = (label: string, value: string): string => `${dim(label.padEnd(9))}${value}`;

function getNetworkRows(networkUrls: string[] | null): string[] {
  if (!networkUrls) return [field('Network', dim('add --host to open it on other devices'))];
  if (networkUrls.length === 0) return [field('Network', dim('this computer is not on a network'))];
  return networkUrls.map((url, index) => field(index === 0 ? 'Network' : '', bold(url)));
}

export function printPreviewReady({ localUrl, networkUrls, docsDir, startupMs }: PreviewDetails): void {
  const rows = [
    `${tone('●', 'success')} ${bold('Live preview')}  ${dim(`ready in ${(startupMs / 1000).toFixed(1)}s · v${getCliVersion()}`)}`,
    '',
    field('Local', bold(accent(localUrl))),
    ...getNetworkRows(networkUrls),
    field('Folder', formatPath(docsDir)),
  ];
  console.log(`${renderPanel(rows)}\n`);
  if (networkUrls) {
    console.log(`  ${tone('▲', 'warning')} Anyone on your network can open this preview while it runs.\n`);
  }
}

export function printShortcuts(): void {
  const shortcuts = [['o', 'open in browser'], ['c', 'clear'], ['q', 'quit']];
  console.log(`  ${shortcuts.map(([key, action]) => `${bold(key)} ${dim(action)}`).join(dim('  ·  '))}\n`);
}

export function printUpdateNotice(currentVersion: string, newerVersion: string): void {
  const versions = `${dim(`v${currentVersion}`)} → ${bold(`v${newerVersion}`)}`;
  console.log(`  ${tone('▲', 'warning')} You're on an older version: ${versions}. Run ${bold(accent(`${CLI_NAME} update`))} to update.\n`);
}

function printEvent(symbol: string, name: Tone, text: string): void {
  const time = new Date().toLocaleTimeString('en-GB');
  // Further lines of a problem line up under the first.
  console.log(`  ${dim(time)}  ${tone(symbol, name)}  ${text.trimEnd().replace(/\n/g, `\n${' '.repeat(15)}`)}`);
}

export function printReload(changedPath: string, kind: string, durationMs: number, isFixed: boolean): void {
  const detail = dim(`${RELOAD_LABELS[kind] ?? kind} · ${durationMs}ms`);
  if (isFixed) printEvent('✔', 'success', `${changedPath}  ${tone('fixed', 'success')}  ${detail}`);
  else printEvent('↻', 'info', `${changedPath}  ${detail}`);
}

export const printProblem = (problem: string): void => printEvent('✖', 'error', problem);

import os from 'node:os';
import { stripVTControlCharacters } from 'node:util';

type Rgb = readonly [red: number, green: number, blue: number];

/** Documentation.AI's brand colour, `--brand` in the Dashboard. */
const BRAND: Rgb = [236, 91, 91];
/** The amber of the logo's bar. */
const AMBER: Rgb = [234, 150, 9];
const WHITE: Rgb = [255, 255, 255];
const COLORS = {
  success: [74, 201, 126],
  warning: [240, 180, 60],
  error: [240, 84, 84],
  info: [110, 168, 254],
} as const satisfies Record<string, Rgb>;

const WORDMARK = [
  '█▀▄ █▀█ █▀▀ █ █ █▀▄▀█ █▀▀ █▄ █ ▀█▀ ▄▀█ ▀█▀ █ █▀█ █▄ █   ▄▀█ █',
  '█▄▀ █▄█ █▄▄ █▄█ █ ▀ █ ██▄ █ ▀█  █  █▀█  █  █ █▄█ █ ▀█ ▄ █▀█ █',
];
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 60;
/** How far the bright band of the wordmark reaches to each side, and how fast it moves, in columns. */
const SHINE_RADIUS = 7;
const SHINE_COLUMNS_PER_FRAME = 3;
const MAX_PANEL_WIDTH = 76;

export type Tone = keyof typeof COLORS;

/** Colour and motion only where a person is watching: not in a pipe, a CI log, or with NO_COLOR. */
const colorDepth = process.stdout.isTTY ? process.stdout.getColorDepth() : 1;
export const isInteractive = Boolean(process.stdout.isTTY) && process.env.TERM !== 'dumb' && !process.env.CI;

function toAnsi256([red, green, blue]: Rgb): number {
  const level = (channel: number) => Math.round((channel / 255) * 5);
  return 16 + 36 * level(red) + 6 * level(green) + level(blue);
}

function paint(text: string, color: Rgb): string {
  if (colorDepth < 8 || !text) return text;
  const code = colorDepth >= 24 ? `2;${color.join(';')}` : `5;${toAnsi256(color)}`;
  return `\x1b[38;${code}m${text}\x1b[39m`;
}

export const bold = (text: string): string => (colorDepth > 1 ? `\x1b[1m${text}\x1b[22m` : text);
export const dim = (text: string): string => (colorDepth > 1 ? `\x1b[2m${text}\x1b[22m` : text);
export const tone = (text: string, name: Tone): string => paint(text, COLORS[name]);
export const accent = (text: string): string => paint(text, AMBER);

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  const channel = (index: 0 | 1 | 2) => Math.round(from[index] + (to[index] - from[index]) * amount);
  return [channel(0), channel(1), channel(2)];
}

const paintColumns = (text: string, getColor: (column: number) => Rgb): string =>
  [...text].map((character, column) => (character === ' ' ? character : paint(character, getColor(column)))).join('');

/** The brand colour with a bright band around the column. */
function getShineColor(column: number, shineAt: number): Rgb {
  const shine = Math.max(0, 1 - Math.abs(column - shineAt) / SHINE_RADIUS);
  return mix(BRAND, WHITE, shine * 0.85);
}

const getColumns = (): number => process.stdout.columns ?? 80;
const fitsWordmark = (): boolean => getColumns() > WORDMARK[0].length + 4;

/** The product's name in the brand colour. `shineAt` moves a bright band across it. */
export function renderWordmark(shineAt = -Infinity): string[] {
  const paintLine = (line: string) => paintColumns(line, (column) => getShineColor(column, shineAt));
  return fitsWordmark()
    ? WORDMARK.map((line) => `  ${paintLine(line)}`)
    : [`  ${bold(paintLine('◆ Documentation.AI'))}`];
}

/** Shortens the home folder to `~`. */
export function formatPath(filePath: string): string {
  const home = os.homedir();
  return filePath === home || filePath.startsWith(`${home}/`) ? `~${filePath.slice(home.length)}` : filePath;
}

/** Breaks lines between words where the terminal ends, and starts every line but the first with the indent. Output that is not a terminal keeps its lines. */
export function wrapText(text: string, indent: string): string {
  const width = isInteractive ? Math.max(20, getColumns() - indent.length - 2) : Infinity;
  const lines = text.trimEnd().split('\n').flatMap((line) => {
    const wrapped = [''];
    for (const word of line.split(' ')) {
      const current = wrapped[wrapped.length - 1];
      if (current && current.length + 1 + word.length > width) wrapped.push(word);
      else wrapped[wrapped.length - 1] = current ? `${current} ${word}` : word;
    }
    return wrapped;
  });
  return lines.join(`\n${indent}`);
}

/** Rows in a rounded frame, as wide as the terminal allows. Rows that don't fit keep their text and lose the frame. */
export function renderPanel(rows: string[]): string {
  const inner = Math.min(getColumns() - 4, MAX_PANEL_WIDTH) - 4;
  const widthOf = (row: string) => [...stripVTControlCharacters(row)].length;
  if (rows.some((row) => widthOf(row) > inner)) return rows.map((row) => `  ${row}`).join('\n');

  const edge = '─'.repeat(inner + 2);
  const last = inner + 3;
  const getEdgeColor = (column: number) => mix(AMBER, BRAND, column / last);
  const side = (column: number) => paint('│', getEdgeColor(column));
  return [
    `  ${paintColumns(`╭${edge}╮`, getEdgeColor)}`,
    ...rows.map((row) => `  ${side(0)} ${row}${' '.repeat(inner - widthOf(row))} ${side(last)}`),
    `  ${paintColumns(`╰${edge}╯`, getEdgeColor)}`,
  ].join('\n');
}

/**
 * Runs the task behind a moving line on stderr, so stdout holds only results. `withWordmark` puts the
 * product's name above it, which stays on screen afterwards.
 */
export async function withProgress<Result>(
  label: string,
  task: () => Promise<Result>,
  { withWordmark = false } = {},
): Promise<Result> {
  if (!isInteractive || !process.stderr.isTTY) return task();

  const { stderr } = process;
  let frame = 0;
  let drawnLines = 0;
  const erase = () => {
    if (drawnLines) stderr.write(`\x1b[${drawnLines}A\x1b[0J`);
  };
  const draw = (lines: string[]) => {
    erase();
    stderr.write(`${lines.join('\n')}\n`);
    drawnLines = lines.length;
  };
  const drawFrame = () => {
    const shineAt = ((frame * SHINE_COLUMNS_PER_FRAME) % (WORDMARK[0].length + 4 * SHINE_RADIUS)) - SHINE_RADIUS;
    const spinner = accent(SPINNER_FRAMES[frame % SPINNER_FRAMES.length]);
    draw([...(withWordmark ? ['', ...renderWordmark(shineAt), ''] : []), `  ${spinner} ${dim(label)}`]);
    frame += 1;
  };
  const showCursor = () => stderr.write('\x1b[?25h');

  stderr.write('\x1b[?25l');
  process.once('exit', showCursor);
  drawFrame();
  const timer = setInterval(drawFrame, FRAME_MS);
  try {
    return await task();
  } finally {
    clearInterval(timer);
    if (withWordmark) draw(['', ...renderWordmark(), '']);
    else erase();
    process.off('exit', showCursor);
    showCursor();
  }
}

export function printError(message: string, hint?: string): void {
  console.error(`${tone('✖', 'error')} ${message}`);
  if (hint) console.error(`  ${dim(hint)}`);
}

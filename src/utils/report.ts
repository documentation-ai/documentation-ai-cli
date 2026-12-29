import { bold, dim, isInteractive, renderPanel, tone, wrapText, type Tone } from './terminal.js';

export const TONE_SYMBOLS: Record<Tone, string> = { success: '✔', warning: '▲', error: '✖', info: '●' };
const MAX_LOCATION_WIDTH = 44;
const INDENT = ' '.repeat(4);

export interface ReportPlace {
  /** `file:line:column`, which most terminals and editors open on a click. */
  location: string;
  text?: string;
  note?: string;
  tone?: Tone;
}

/** One problem and every place it is in. */
export interface ReportGroup {
  tone: Tone;
  title: string;
  note?: string;
  detail?: string;
  places: ReportPlace[];
  /** Places left out of the list. */
  hiddenPlaceCount?: number;
}

export interface ReportCount {
  tone: Tone;
  count: number;
  label: string;
}

export interface Report {
  isPassed: boolean;
  groups: ReportGroup[];
  counts: ReportCount[];
  successTitle: string;
  /** Shown when the check fails without an error, because an option such as `--strict` asked for that. */
  strictFailureTitle?: string;
  /** What was checked, such as "48 files". */
  scope: string;
}

export const formatCount = (count: number, label: string): string =>
  `${count.toLocaleString('en-US')} ${label}${count === 1 ? '' : 's'}`;

export function formatLocation(file: string, line?: number, column?: number): string {
  return [file, line || undefined, (line && column) || undefined].filter((part) => part !== undefined).join(':');
}

function renderGroup({ tone: groupTone, title, note, detail, places, hiddenPlaceCount = 0 }: ReportGroup): string {
  const locationWidth = Math.min(MAX_LOCATION_WIDTH, Math.max(...places.map(({ location }) => location.length)));
  const placeLines = places.map((place) => {
    const symbol = place.tone ? `${tone(TONE_SYMBOLS[place.tone], place.tone)} ` : '';
    const text = place.text ? `  ${place.text.trim().replace(/\s*\n\s*/g, ' ')}` : '';
    const placeNote = place.note ? `  ${dim(place.note)}` : '';
    const location = text || placeNote ? place.location.padEnd(locationWidth) : place.location;
    return `${INDENT}${symbol}${place.tone ? location : dim(location)}${text}${placeNote}`;
  });
  return [
    `  ${tone(TONE_SYMBOLS[groupTone], groupTone)} ${bold(wrapText(title, INDENT))}${note ? `  ${dim(note)}` : ''}`,
    ...(detail ? [`${INDENT}${wrapText(detail, INDENT)}`] : []),
    ...placeLines,
    ...(hiddenPlaceCount > 0 ? [dim(`${INDENT}… and ${formatCount(hiddenPlaceCount, 'more place')}`)] : []),
  ].join('\n');
}

/** The problems, then how it went: framed on a terminal, one line elsewhere. */
export function renderReport({ isPassed, groups, counts, successTitle, strictFailureTitle, scope }: Report): string {
  const found = counts.filter(({ count }) => count > 0);
  const outcome = found.map(({ tone: countTone, count, label }) => tone(`${TONE_SYMBOLS[countTone]} ${formatCount(count, label)}`, countTone));
  if (isPassed) {
    outcome.unshift(`${tone(TONE_SYMBOLS.success, 'success')} ${bold(successTitle)}`);
  } else if (strictFailureTitle && !found.some(({ tone: countTone }) => countTone === 'error')) {
    outcome.unshift(`${tone(TONE_SYMBOLS.error, 'error')} ${bold(strictFailureTitle)}`);
  }
  const separator = dim('  ·  ');
  const summary = isInteractive
    ? renderPanel([outcome.join(separator), dim(scope)])
    : `  ${[...outcome, scope].join(separator)}`;
  return ['', ...groups.flatMap((group) => [renderGroup(group), '']), summary, ''].join('\n');
}

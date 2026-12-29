import { CONFIG_FILE, isWebAddress, leavesWorkspace, statConfinedFile } from '../utils/workspace-files.js';
import type { ValidationFinding } from './validate.types.js';

const EXTERNAL_URL_RE = /^(?:https?:|data:|mailto:|tel:|\/\/)/i;
const MEDIA_HINT = 'Publishing does not upload media. Add these files to your Media Library and use the links it gives you.';

/** The files documentation.json adds to every page. A publish skips one that breaks these rules, so its effect is lost. */
const CUSTOM_ASSETS = [
  { key: 'customCss', label: 'Custom CSS', codePrefix: 'custom_css', extensions: /\.css$/, example: 'styles/site.css' },
  { key: 'scripts', label: 'Script', codePrefix: 'script', extensions: /\.m?js$/, example: 'scripts/site.js' },
] as const;

const LOGO_KEYS = ['logo', 'logo-light', 'logo-dark', 'logo-small-light', 'logo-small-dark'];

/** The warning for an image, video or icon kept in the repository: a publish uploads text files only. */
export function checkLocalMedia(
  url: string,
  place: Pick<ValidationFinding, 'file' | 'line' | 'pointer'>,
): ValidationFinding | null {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('#') || EXTERNAL_URL_RE.test(trimmed)) return null;
  return {
    severity: 'warning',
    code: 'local_media_not_published',
    ...place,
    message: `"${trimmed}" won't show on your live site`,
    hint: MEDIA_HINT,
  };
}

function checkCustomAsset(
  docsDir: string,
  src: string,
  pointer: string,
  { label, codePrefix, extensions, example }: (typeof CUSTOM_ASSETS)[number],
): ValidationFinding | null {
  const toFinding = (problem: string, message: string): ValidationFinding => ({
    severity: 'error', code: `${codePrefix}_${problem}`, file: CONFIG_FILE, pointer, message,
  });

  if (isWebAddress(src)) {
    return URL.canParse(src) ? null : toFinding('invalid_url', `${label} "${src}" is not a valid web address.`);
  }
  const isPlainPath = !leavesWorkspace(src) && !src.startsWith('./') && !src.includes('\\') && extensions.test(src);
  if (!isPlainPath) {
    return toFinding('invalid_path', `${label} "${src}" is skipped on publish. Write it like "${example}".`);
  }
  return statConfinedFile(docsDir, src)?.isFile() ? null : toFinding('missing', `${label} "${src}" does not exist.`);
}

/** Checks the `customCss` and `scripts` of documentation.json. Files at a web address are not requested. */
export function validateCustomAssets(docsDir: string, config: Record<string, unknown>): ValidationFinding[] {
  return CUSTOM_ASSETS.flatMap((kind) => {
    const entries = config[kind.key];
    if (!Array.isArray(entries)) return [];
    return entries.flatMap((entry: unknown, index) => {
      const isPlainEntry = typeof entry === 'string';
      const src = isPlainEntry ? entry : (entry as { src?: unknown } | null)?.src;
      if (typeof src !== 'string' || !src.trim()) return [];
      const pointer = `/${kind.key}/${index}${isPlainEntry ? '' : '/src'}`;
      return checkCustomAsset(docsDir, src.trim(), pointer, kind) ?? [];
    });
  });
}

/** Warns about a logo or favicon kept in the repository. */
export function validateConfigMediaAssets(config: Record<string, unknown>): ValidationFinding[] {
  const favicon = config.favicon as { light?: unknown; dark?: unknown } | null | undefined;
  const mediaSettings: [pointer: string, value: unknown][] = [
    ...LOGO_KEYS.map((key): [string, unknown] => [`/${key}`, config[key]]),
    ['/favicon', favicon],
    ['/favicon/light', favicon?.light],
    ['/favicon/dark', favicon?.dark],
  ];
  return mediaSettings.flatMap(([pointer, value]) =>
    typeof value === 'string' ? checkLocalMedia(value, { file: CONFIG_FILE, pointer }) ?? [] : [],
  );
}

import { generateApiPages, type ApiPages } from '../helpers/api-pages.js';
import { mdxConfigOf } from '../helpers/mdx-config.js';
import { resolvePublishedWorkspaceFiles } from '../helpers/published-files.js';
import { runCheckCommand, type CheckCommandOptions, type CheckContext, type CheckOutcome } from '../utils/check-command.js';
import { formatCount, formatLocation, type ReportGroup } from '../utils/report.js';
import { CONFIG_FILE, isMarkdownFile, isWebAddress, listWorkspaceFiles, readConfinedText } from '../utils/workspace-files.js';
import { validateConfigMediaAssets, validateCustomAssets } from '../validate/asset-checks.js';
import { createConfigPositionFinder } from '../validate/config-position.js';
import { validateMdxFile } from '../validate/mdx.validator.js';
import type { DocumentationConfig } from '../validate/navigation.types.js';
import { validateConfig } from '../validate/navigation.validator.js';
import { parseConfig } from '../validate/navigation.visitor.js';
import type { ValidateResult, ValidationFinding } from '../validate/validate.types.js';

export interface ValidateCommandOptions extends CheckCommandOptions {
  skipSpecs?: boolean;
  strict?: boolean;
}

/** What the generators put before the reason, which names the group or the spec the report already shows. */
const SPEC_ERROR_PREFIX_RE = /^Failed to process ".*?": (?:\w+ validation failed for .+?: )?(?:Swagger schema validation failed\.\s*)?/;
const SPEC_POSITION_RE = /\((\d+):(\d+)\)/;

function parseConfigOrNull(configText: string): DocumentationConfig | null {
  try {
    return parseConfig(configText);
  } catch {
    return null;
  }
}

function toSpecFindings({ problems, unreachableSpecs, unboundPages }: ApiPages): ValidationFinding[] {
  return [
    ...problems.map(({ ref, message }): ValidationFinding => {
      const isLocalSpec = ref !== null && !isWebAddress(ref);
      const reason = message.replace(SPEC_ERROR_PREFIX_RE, '').trim();
      const position = isLocalSpec ? SPEC_POSITION_RE.exec(reason) : null;
      return {
        severity: 'error',
        code: 'spec_invalid',
        file: isLocalSpec ? ref : CONFIG_FILE,
        ...(position && { line: Number(position[1]), column: Number(position[2]) }),
        message: isLocalSpec || ref === null ? reason : `${ref}: ${reason}`,
      };
    }),
    ...unreachableSpecs.map((ref): ValidationFinding => ({
      severity: 'warning',
      code: 'spec_not_checked',
      file: CONFIG_FILE,
      message: `The spec at ${ref} could not be downloaded, so it and its pages were not checked.`,
    })),
    ...unboundPages.map(({ path, operation, pointer }): ValidationFinding => ({
      severity: 'error',
      code: 'spec_operation_not_found',
      file: CONFIG_FILE,
      pointer,
      message: `The page "${path}" shows "${operation}", which its spec does not have.`,
    })),
  ];
}

function validateSiteConfig(
  { docsDir, configText }: CheckContext,
  config: DocumentationConfig | null,
  apiPages: ApiPages | undefined,
  skipSpecs: boolean,
): ValidationFinding[] {
  const { errors, warnings } = validateConfig(config ?? configText, {
    files: listWorkspaceFiles(docsDir),
    apiPages,
    skipSpecs,
  });
  return [
    ...errors.map((issue): ValidationFinding => ({ severity: 'error', file: CONFIG_FILE, ...issue })),
    ...warnings.map((issue): ValidationFinding => ({ severity: 'warning', file: CONFIG_FILE, ...issue })),
    ...(config ? [...validateCustomAssets(docsDir, config), ...validateConfigMediaAssets(config)] : []),
  ];
}

/** One group for each finding. The ones that share a title are one problem in many places. */
function toReportGroups(findings: ValidationFinding[]): ReportGroup[] {
  const groups = new Map<string, ReportGroup>();
  findings.forEach(({ severity, code, file, line, column, message, hint }, index) => {
    const location = formatLocation(file, line, column);
    const key = hint ? code : String(index);
    const group = groups.get(key);
    if (group) group.places.push({ location, text: message });
    else if (hint) groups.set(key, { tone: severity, title: hint, note: code, places: [{ location, text: message }] });
    else groups.set(key, { tone: severity, title: message, note: code, places: [{ location }] });
  });
  return [...groups.values()];
}

async function checkSite(context: CheckContext, { skipSpecs = false, strict }: ValidateCommandOptions): Promise<CheckOutcome> {
  const { docsDir, configText, selectedFiles } = context;
  const config = parseConfigOrNull(configText);
  const apiPages = config ? await generateApiPages(docsDir, config, { skipSpecs }) : undefined;
  const findings = validateSiteConfig(context, config, apiPages, skipSpecs);
  if (apiPages) findings.push(...toSpecFindings(apiPages));

  const pageFiles = selectedFiles
    ? [...selectedFiles].filter(isMarkdownFile).sort()
    : resolvePublishedWorkspaceFiles(docsDir, config).allFiles;
  const mdxConfig = mdxConfigOf(config);
  for (const file of pageFiles) {
    const content = readConfinedText(docsDir, file) ?? '';
    findings.push(...(await validateMdxFile(docsDir, file, content, mdxConfig)));
  }

  const findConfigPosition = createConfigPositionFinder(configText);
  const locatedFindings = findings.map((finding) =>
    finding.pointer && finding.line === undefined ? { ...finding, ...findConfigPosition(finding.pointer) } : finding,
  );
  const errors = locatedFindings.filter(({ severity }) => severity === 'error');
  const warnings = locatedFindings.filter(({ severity }) => severity === 'warning');
  const isPassed = errors.length === 0 && (!strict || warnings.length === 0);
  const specsChecked = apiPages?.specCount ?? 0;
  const result: ValidateResult = {
    ok: isPassed,
    directory: docsDir,
    errors,
    warnings,
    summary: { filesChecked: pageFiles.length + 1, specsChecked, errorCount: errors.length, warningCount: warnings.length },
  };
  return {
    isPassed,
    payload: result,
    groups: toReportGroups([...errors, ...warnings]),
    counts: [
      { tone: 'error', count: errors.length, label: 'error' },
      { tone: 'warning', count: warnings.length, label: 'warning' },
    ],
    successTitle: 'Ready to publish',
    strictFailureTitle: 'Warnings fail with --strict',
    scope: [formatCount(result.summary.filesChecked, 'file'), ...(specsChecked ? [formatCount(specsChecked, 'API spec')] : [])].join(', '),
  };
}

/** Finds what would break when the documentation is published. */
export const runValidateCommand = (directory: string | undefined, options: ValidateCommandOptions = {}): Promise<number> =>
  runCheckCommand(directory, options, 'Checking your documentation', (context) => checkSite(context, options));

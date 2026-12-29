import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { ensureClient } from '../client/client-manager.js';
import { getSpecCacheDir } from '../config/brand.js';
import { getErrorMessage } from '../utils/errors.js';
import { isWebAddress, listWorkspaceFiles, readConfinedText } from '../utils/workspace-files.js';
import { SPEC_KEYS, type DocumentationConfig, type NavNode, type SpecKey } from '../validate/navigation.types.js';
import { joinPointer, toNavPath, walkSiteEntries } from '../validate/navigation.visitor.js';

type SpecPages = Record<string, { generatedFiles: string[]; injectedPages: string[] }>;

/** The API page generators a publish runs, which ship with the preview app. */
interface DocsPipeline {
  generateApiDocumentation(
    config: DocumentationConfig,
    docsDir: string,
  ): Promise<{ success: boolean; error?: string; updatedConfig: DocumentationConfig; openAPIMetadata: SpecPages }>;
  generateAsyncApiPages(navigation: unknown, docsDir: string): Promise<{ navigation: unknown; metadata: SpecPages }>;
  generateGraphQLPages(navigation: unknown, docsDir: string): Promise<{ navigation: unknown; metadata: SpecPages }>;
}

/** A spec documentation.json names, by file or by web address. */
interface SpecReference {
  key: SpecKey;
  ref: string;
  /** Where its pages go, relative to the documentation root. */
  outputDir: string;
}

export interface SpecProblem {
  /** The spec, or null when specs only fail together, such as two that make the same page. */
  ref: string | null;
  message: string;
}

export interface ApiPages {
  /** Navigation paths of the pages a publish makes from the specs. */
  paths: Set<string>;
  specCount: number;
  /** What a publish would stop on. */
  problems: SpecProblem[];
  /** Specs at a web address that could not be reached and have no saved copy. */
  unreachableSpecs: string[];
  /** Pages set to show an operation that their spec does not have. */
  unboundPages: { path: string; operation: string; pointer: string }[];
  /** Folders whose pages are not all known, because the spec that fills them has a problem or was not reached. */
  unknownDirs: string[];
}

const PIPELINE_FILE_NAME = 'docs-pipeline.cjs';
/** What the generators read: specs with the files they reference, and the pages endpoints are added to. */
const PIPELINE_INPUT_RE = /\.(?:json|ya?ml|graphqls?|gql|mdx?)$/i;
/** A page's `openapi` setting names an operation too: `api/users.yaml GET /users`. */
const PAGE_OPERATION_RE = /^(.*?)\s+((?:get|post|put|delete|patch|head|options|trace)\s+\/\S*)$/i;
const DOWNLOAD_FAILURE_RE = /Could not fetch|Error downloading|Error opening/;
const DEFAULT_REMOTE_OUTPUT_DIR = 'api-reference';

/** Whether a publish makes this page from a spec, or may do so from one that could not be read. */
export const canBeApiPage = ({ paths, unknownDirs }: ApiPages, navPath: string): boolean =>
  paths.has(navPath) || unknownDirs.some((dir) => dir === '' || navPath.startsWith(`${dir}/`));

async function loadDocsPipeline(): Promise<DocsPipeline> {
  // Specs at a web address keep their last copy here, shared with the preview.
  process.env.DOCAI_SPEC_CACHE_DIR = getSpecCacheDir();
  return createRequire(import.meta.url)(path.join(await ensureClient(), PIPELINE_FILE_NAME)) as DocsPipeline;
}

const readSpecRef = (value: string): string => (PAGE_OPERATION_RE.exec(value)?.[1] ?? value).trim();

function getOutputDir(node: NavNode, key: SpecKey, ref: string): string {
  if (!isWebAddress(ref)) return toNavPath(path.posix.normalize(path.posix.dirname(ref))).replace(/^\.$/, '');
  const outputDir = node[`${key}-output`];
  return toNavPath(typeof outputDir === 'string' && outputDir ? outputDir : DEFAULT_REMOTE_OUTPUT_DIR);
}

function findSpecReferences(config: DocumentationConfig): { specs: SpecReference[]; problems: SpecProblem[] } {
  const references = new Map<string, SpecReference>();
  const problems: SpecProblem[] = [];
  walkSiteEntries(config, (node) => {
    for (const key of SPEC_KEYS) {
      const value = node[key];
      if (!value) continue;
      if (typeof value !== 'string') {
        problems.push({ ref: null, message: `"${key}" must be the path or web address of one spec.` });
        continue;
      }
      const ref = readSpecRef(value);
      const outputDir = getOutputDir(node, key, ref);
      references.set(`${key} ${ref} ${outputDir}`, { key, ref, outputDir });
    }
  });
  return { specs: [...references.values()], problems };
}

/** documentation.json without the specs that don't match. */
function keepSpecs(config: DocumentationConfig, isKept: (key: string, value: unknown) => boolean): DocumentationConfig {
  const isSpecKey = (key: string) => (SPEC_KEYS as readonly string[]).includes(key);
  return JSON.parse(JSON.stringify(config, (key, value) => (isSpecKey(key) && !isKept(key, value) ? undefined : value)));
}

/** Runs the generators as a publish does. They write pages beside the specs, so they get a copy of the files. */
async function runGenerators(pipeline: DocsPipeline, docsDir: string, config: DocumentationConfig): Promise<SpecPages> {
  const specFiles = new Set(findSpecReferences(config).specs.map(({ ref }) => path.posix.normalize(ref)));
  const temporaryDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dai-specs-')));
  const copyDir = path.join(temporaryDir, 'docs');
  try {
    mkdirSync(copyDir);
    for (const file of listWorkspaceFiles(docsDir, (relPath) => PIPELINE_INPUT_RE.test(relPath) || specFiles.has(relPath))) {
      const content = readConfinedText(docsDir, file);
      if (content === null) continue;
      mkdirSync(path.join(copyDir, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(copyDir, file), content);
    }

    const openApi = await pipeline.generateApiDocumentation(config, copyDir);
    if (!openApi.success) throw new Error(openApi.error);
    const asyncApi = await pipeline.generateAsyncApiPages(openApi.updatedConfig.navigation, copyDir);
    const graphQL = await pipeline.generateGraphQLPages(asyncApi.navigation, copyDir);
    return { ...openApi.openAPIMetadata, ...asyncApi.metadata, ...graphQL.metadata };
  } catch (error) {
    throw new Error(getErrorMessage(error).replaceAll(`${copyDir}${path.sep}`, ''));
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true });
  }
}

function findUnboundPages(
  config: DocumentationConfig,
  injectedPaths: Set<string>,
  failedRefs: Set<string>,
): ApiPages['unboundPages'] {
  const unboundPages: ApiPages['unboundPages'] = [];
  walkSiteEntries(config, (node, { kind, pointer }) => {
    if (kind !== 'page' || typeof node.path !== 'string' || typeof node.openapi !== 'string') return;
    if (injectedPaths.has(toNavPath(node.path)) || failedRefs.has(readSpecRef(node.openapi))) return;
    unboundPages.push({ path: toNavPath(node.path), operation: node.openapi, pointer: `${pointer}${joinPointer('openapi')}` });
  });
  return unboundPages;
}

/**
 * The API pages a publish makes from the specs in documentation.json, and what is wrong with those specs.
 * It runs the generators a publish runs, so both agree on which specs are valid and what their pages are called.
 * With `skipSpecs` no spec is read, and any page in their folders may be one of theirs.
 */
export async function generateApiPages(
  docsDir: string,
  config: DocumentationConfig,
  { skipSpecs = false }: { skipSpecs?: boolean } = {},
): Promise<ApiPages> {
  const { specs, problems } = findSpecReferences(config);
  const apiPages: ApiPages = {
    paths: new Set(),
    specCount: new Set(specs.map(({ ref }) => ref)).size,
    problems,
    unreachableSpecs: [],
    unboundPages: [],
    unknownDirs: [],
  };
  if (skipSpecs) return { ...apiPages, specCount: 0, problems: [], unknownDirs: specs.map(({ outputDir }) => outputDir) };
  if (specs.length === 0) return apiPages;

  const pipeline = await loadDocsPipeline();
  const injectedPaths = new Set<string>();
  const failedRefs = new Set<string>();
  const addPages = (specPages: SpecPages) => {
    for (const { generatedFiles, injectedPages } of Object.values(specPages)) {
      for (const pagePath of generatedFiles) apiPages.paths.add(toNavPath(pagePath));
      for (const pagePath of injectedPages) injectedPaths.add(toNavPath(pagePath));
    }
  };

  try {
    addPages(await runGenerators(pipeline, docsDir, keepSpecs(config, (_, value) => typeof value === 'string')));
  } catch (error) {
    // The generators stop at the first problem. One spec at a time finds the rest, and the pages of the good ones.
    for (const spec of specs) {
      try {
        const isThisSpec = (key: string, value: unknown) =>
          key === spec.key && typeof value === 'string' && readSpecRef(value) === spec.ref;
        addPages(await runGenerators(pipeline, docsDir, keepSpecs(config, isThisSpec)));
      } catch (specError) {
        const message = getErrorMessage(specError);
        failedRefs.add(spec.ref);
        apiPages.unknownDirs.push(spec.outputDir);
        if (isWebAddress(spec.ref) && DOWNLOAD_FAILURE_RE.test(message)) apiPages.unreachableSpecs.push(spec.ref);
        else apiPages.problems.push({ ref: spec.ref, message });
      }
    }
    if (failedRefs.size === 0) apiPages.problems.push({ ref: null, message: getErrorMessage(error) });
  }

  apiPages.unboundPages = findUnboundPages(config, injectedPaths, failedRefs);
  return apiPages;
}

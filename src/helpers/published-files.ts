import { navigationPages, normalizePath } from '../broken-links/buildLookup.js';
import { isMarkdownFile, listWorkspaceFiles } from '../utils/workspace-files.js';
import { toNavPath } from '../validate/navigation.visitor.js';

const SNIPPET_FILE_RE = /^snippets\/.*\.(?:mdx|md)$/i;

export interface PublishedPageFile {
  /** Workspace-relative POSIX path to the actual `.mdx` / `.md` file. */
  relPath: string;
  /** Normalized URL page path (no leading or trailing slashes). */
  pagePath: string;
}

export interface PublishedWorkspaceFiles {
  /** Resolved files declared in `navigation` (including `menus`), `hidden.pages`, and `initialRoute`. */
  pageFiles: PublishedPageFile[];
  /** Navigation pages without a file, by the `.mdx` they would have. API pages made from a spec are among them. */
  missingPages: PublishedPageFile[];
  /** Markdown and MDX files under `snippets/`. */
  snippetFiles: string[];
  /** Deduplicated sorted list of `pageFiles` + `snippetFiles` paths. */
  allFiles: string[];
}

/** The files a navigation path can be: the site has no fallback to a folder's index page. */
export const getPageFileCandidates = (navPath: string): string[] => [`${navPath}.mdx`, `${navPath}.md`];

/**
 * Resolves only the documentation files that are part of the published site
 * (`navigation` including `menus`, `hidden.pages`, `initialRoute`, and `snippets/**`),
 * matching DocumentationAI-Backend deployment rules.
 *
 * Unlisted repository files (e.g. `README.md`, `CHANGELOG.md`, drafts) are excluded
 * unless the caller explicitly requests them via `--files`.
 */
export function resolvePublishedWorkspaceFiles(
  docsDir: string,
  config: unknown,
): PublishedWorkspaceFiles {
  const pageFiles: PublishedPageFile[] = [];
  const seenPageFiles = new Set<string>();

  const missingPages: PublishedPageFile[] = [];
  const workspaceFiles = new Set(listWorkspaceFiles(docsDir, isMarkdownFile));

  const addPageEntry = (rawFilePath: string, pagePath: string): void => {
    const candidates = getPageFileCandidates(toNavPath(rawFilePath));
    const resolvedFile = candidates.find((candidate) => workspaceFiles.has(candidate));
    if (!resolvedFile) {
      missingPages.push({ relPath: candidates[0], pagePath: normalizePath(pagePath) });
      return;
    }
    if (seenPageFiles.has(resolvedFile)) return;
    seenPageFiles.add(resolvedFile);
    pageFiles.push({ relPath: resolvedFile, pagePath: normalizePath(pagePath) });
  };

  for (const page of navigationPages(config)) {
    addPageEntry(page.filePath, page.pagePath);
  }

  if (config && typeof config === 'object') {
    const initialRoute = (config as { initialRoute?: unknown }).initialRoute;
    if (typeof initialRoute === 'string' && initialRoute.trim()) {
      const cleanRoute = initialRoute.trim().replace(/^\/+|\/+$/g, '');
      if (cleanRoute) {
        addPageEntry(cleanRoute, cleanRoute);
      }
    }
  }

  pageFiles.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const snippetFiles = [...workspaceFiles].filter((relPath) => SNIPPET_FILE_RE.test(relPath));
  const allFiles = [...new Set([...pageFiles.map((page) => page.relPath), ...snippetFiles])].sort();

  return { pageFiles, missingPages, snippetFiles, allFiles };
}

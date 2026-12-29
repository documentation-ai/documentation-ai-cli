// Ported from DocumentationAI-Backend/src/services/link-check/aggregate.ts.
/**
 * Collapse findings into grouped problems by reason and targetKey.
 */

import { FINDING_STATUS } from './linkCheck.types.js';
import type { Finding, FindingReason, FindingStatus } from './linkCheck.types.js';

export interface FindingSource {
  source: string;
  line: number;
  column: number;
  raw: string;
}

export interface FindingGroup {
  targetKey: string;
  reason: FindingReason;
  status: FindingStatus;
  count: number;
  /** Distinct pages referencing this target. */
  pageCount: number;
  sources: FindingSource[];
  httpStatus?: number;
  detail?: string;
}

export function aggregate(findings: readonly Finding[]): FindingGroup[] {
  const groups = new Map<string, Omit<FindingGroup, 'pageCount'> & { pages: Set<string> }>();

  for (const finding of findings) {
    const key = `${finding.reason}|${finding.targetKey}`;
    let group = groups.get(key);

    if (!group) {
      group = {
        targetKey: finding.targetKey,
        reason: finding.reason,
        status: FINDING_STATUS[finding.reason],
        count: 0,
        sources: [],
        pages: new Set<string>(),
        httpStatus: finding.httpStatus,
        detail: finding.detail,
      };
      groups.set(key, group);
    }

    group.count++;
    group.pages.add(finding.link.source);

    const { source, line, column, raw } = finding.link;
    group.sources.push({ source, line, column, raw });
  }

  return [...groups.values()]
    .map(({ pages, ...group }) => ({ ...group, pageCount: pages.size }))
    .sort((a, b) => b.count - a.count || a.targetKey.localeCompare(b.targetKey));
}

export interface ScanSummary {
  problems: number;
  totalReferences: number;
  byStatus: Record<FindingStatus, number>;
}

/** Headline counts for the run summary. */
export function summarize(groups: readonly FindingGroup[]): ScanSummary {
  const byStatus: Record<FindingStatus, number> = {
    broken: 0,
    unverified: 0,
    not_checked: 0,
  };

  let totalReferences = 0;
  for (const group of groups) {
    byStatus[group.status] += group.count;
    totalReferences += group.count;
  }

  return {
    problems: groups.length,
    totalReferences,
    byStatus,
  };
}

// Ported from DocumentationAI-Backend/src/services/link-check/externalCheck.ts.
/**
 * SSRF-hardened external URL checker.
 *
 * Redirects are followed manually
 * (`redirect: 'manual'`, up to `MAX_HTTP_REDIRECT_HOPS`) and every hop's
 * resolved IP addresses are verified as public unicast via `ipaddr.js`
 * (including IPv4-mapped IPv6 addresses) before issuing a request.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

import { getErrorMessage } from '../utils/errors.js';
import { normalizeHost } from './buildLookup.js';
import type { ExtractedLink, Finding } from './linkCheck.types.js';

const USER_AGENT =
  'documentation-ai-link-checker/1.0 (+https://documentation.ai/link-checker)';

/** Ceiling for one request. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Ceiling for one URL including every redirect hop. */
const URL_BUDGET_MS = 20_000;
const MAX_HTTP_REDIRECT_HOPS = 5;

const MAX_URLS_PER_RUN = 2000;
const MAX_URLS_PER_HOST_PER_RUN = 200;

const GLOBAL_CONCURRENCY = 10;
const PER_HOST_MIN_DELAY_MS = 250;
const HOST_FAILURE_LIMIT = 3;

const PUBLIC_INTERNET_RANGE = 'unicast';

export type UrlVerdict = 'ok' | 'broken' | 'unverified';

export interface UrlCheckResult {
  url: string;
  verdict: UrlVerdict;
  /** Final HTTP status, when one was obtained. */
  status: number | null;
  /** Why the verdict is not conclusive, for `unverified` or DNS failures. */
  error?: string;
}

export type RoutabilityFailure =
  /** DNS says the hostname does not exist. Evidence, not ambiguity. */
  | 'unresolvable'
  /** It resolves to a non-public address or uses an unsupported scheme. */
  | 'blocked';

export type LookupAllFn = (hostname: string) => Promise<Array<{ address: string }>>;

export type RoutableCheckFn = (
  url: string,
  seen?: Map<string, RoutabilityFailure | null>,
) => Promise<RoutabilityFailure | null>;

export interface CheckDeps {
  fetch?: typeof globalThis.fetch;
  /** Routability verdicts shared across one `checkUrls` call, keyed by host. */
  routable?: Map<string, RoutabilityFailure | null>;
  /** Override for unit testing without live DNS. */
  routableCheck?: RoutableCheckFn;
  /** Optional custom DNS lookup used by the default `checkUrlIsRoutable`. */
  lookup?: LookupAllFn;
}

// ─── URL safety ────────────────────────────────────────────────

/**
 * Returns true only for public unicast IPv4/IPv6 addresses.
 * IPv4-mapped IPv6 addresses (e.g. `::ffff:127.0.0.1`, `::ffff:169.254.169.254`)
 * are unwrapped and evaluated against the IPv4 range.
 */
export function isPubliclyRoutableAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const parsed = ipaddr.parse(address);

  if (parsed.kind() === 'ipv6') {
    const ipv6 = parsed as ipaddr.IPv6;
    if (ipv6.isIPv4MappedAddress()) {
      return ipv6.toIPv4Address().range() === PUBLIC_INTERNET_RANGE;
    }
  }

  return parsed.range() === PUBLIC_INTERNET_RANGE;
}

function isLiteralAddress(hostname: string): boolean {
  return isIP(hostname.replace(/^\[|\]$/g, '')) !== 0;
}

const defaultLookupAll: LookupAllFn = (hostname) => lookup(hostname, { all: true });

export async function checkUrlIsRoutable(
  raw: string,
  seen?: Map<string, RoutabilityFailure | null>,
  lookupFn: LookupAllFn = defaultLookupAll,
): Promise<RoutabilityFailure | null> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'blocked';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'blocked';
  }

  const host = parsed.hostname;
  const cached = seen?.get(host);
  if (cached !== undefined) return cached;

  const bareHost = host.replace(/^\[|\]$/g, '');
  let verdict: RoutabilityFailure | null;

  if (isLiteralAddress(bareHost)) {
    verdict = isPubliclyRoutableAddress(bareHost) ? null : 'blocked';
  } else {
    try {
      const entries = await lookupFn(bareHost);
      if (entries.length === 0) {
        verdict = 'unresolvable';
      } else {
        verdict = entries.every((entry) => isPubliclyRoutableAddress(entry.address))
          ? null
          : 'blocked';
      }
    } catch (error) {
      verdict = (error as NodeJS.ErrnoException)?.code === 'ENOTFOUND' ? 'unresolvable' : 'blocked';
    }
  }

  seen?.set(host, verdict);
  return verdict;
}

// ─── Single URL ────────────────────────────────────────────────

/** Tells a host that does not exist from a computer without a connection. */
const ALWAYS_ONLINE_URL = 'https://documentation.ai';

type StatusAction = 'ok' | 'broken' | 'retry-get' | 'unverified';

/**
 * 405/403/501 retry with a ranged GET because some servers block HEAD.
 * 404/410 are confirmed with a GET too: some servers answer HEAD with 404 for pages they serve.
 * Remaining statuses (403 on GET, 429, 5xx, etc.) are `unverified`.
 */
function classifyStatus(status: number): StatusAction {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404 || status === 410) return 'broken';
  if (status === 405 || status === 403 || status === 501) return 'retry-get';
  return 'unverified';
}

const isRedirect = (status: number) => status >= 300 && status < 400;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Check one URL, following redirects manually and validating every hop. */
export async function checkUrl(url: string, deps: CheckDeps = {}): Promise<UrlCheckResult> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const doRoutableCheck: RoutableCheckFn =
    deps.routableCheck ?? ((target, seen) => checkUrlIsRoutable(target, seen, deps.lookup));

  const deadline = Date.now() + URL_BUDGET_MS;

  const request = (target: string, method: 'HEAD' | 'GET') =>
    doFetch(target, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(
        Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())),
      ),
      headers: {
        'User-Agent': USER_AGENT,
        ...(method === 'GET' ? { Range: 'bytes=0-0' } : {}),
      },
    });

  let current = url;

  for (let hop = 0; hop <= MAX_HTTP_REDIRECT_HOPS; hop++) {
    const failure = await doRoutableCheck(current, deps.routable);

    if (failure === 'unresolvable' && (await doRoutableCheck(ALWAYS_ONLINE_URL, deps.routable)) === 'unresolvable') {
      return { url, verdict: 'unverified', status: null, error: 'no internet connection' };
    }

    if (failure === 'unresolvable') {
      let hostLabel = current;
      try {
        hostLabel = new URL(current).hostname;
      } catch {
        // Keep full string if URL parsing fails.
      }
      return {
        url,
        verdict: 'broken',
        status: null,
        error: `the host ${hostLabel} does not exist`,
      };
    }

    if (failure) {
      return {
        url,
        verdict: 'unverified',
        status: null,
        error: 'address is not publicly routable',
      };
    }

    let response: Response;
    try {
      response = await request(current, 'HEAD');
      if (['retry-get', 'broken'].includes(classifyStatus(response.status))) {
        await response.body?.cancel();
        response = await request(current, 'GET');
        await response.body?.cancel();
      }
    } catch (error) {
      return { url, verdict: 'unverified', status: null, error: getErrorMessage(error) };
    }

    if (isRedirect(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) {
        return {
          url,
          verdict: 'unverified',
          status: response.status,
          error: 'redirect without a location header',
        };
      }
      try {
        current = new URL(location, current).href;
      } catch {
        return {
          url,
          verdict: 'unverified',
          status: response.status,
          error: `invalid redirect location "${location}"`,
        };
      }
      continue;
    }

    const action = classifyStatus(response.status);
    if (action === 'ok') return { url, verdict: 'ok', status: response.status };
    if (action === 'broken') return { url, verdict: 'broken', status: response.status };
    return {
      url,
      verdict: 'unverified',
      status: response.status,
      error: `HTTP ${response.status}`,
    };
  }

  return { url, verdict: 'unverified', status: null, error: 'too many redirects' };
}

// ─── Many URLs ─────────────────────────────────────────────────

export interface CheckManyResult {
  results: Map<string, UrlCheckResult>;
  notChecked: Array<{ url: string; reason: string }>;
}

/**
 * Check a set of URLs with bounded concurrency and per-host rate limiting.
 */
export async function checkUrls(
  urls: Iterable<string>,
  deps: CheckDeps = {},
): Promise<CheckManyResult> {
  const results = new Map<string, UrlCheckResult>();
  const notChecked: CheckManyResult['notChecked'] = [];
  const checkDeps: CheckDeps = { ...deps, routable: deps.routable ?? new Map() };

  const byHost = new Map<string, string[]>();
  let accepted = 0;

  for (const url of new Set(urls)) {
    if (accepted >= MAX_URLS_PER_RUN) {
      notChecked.push({ url, reason: `run limit of ${MAX_URLS_PER_RUN} URLs reached` });
      continue;
    }

    const host = normalizeHost(url);
    const queue = byHost.get(host) ?? [];

    if (queue.length >= MAX_URLS_PER_HOST_PER_RUN) {
      notChecked.push({
        url,
        reason: `limit of ${MAX_URLS_PER_HOST_PER_RUN} URLs per host reached for ${host}`,
      });
      continue;
    }

    queue.push(url);
    byHost.set(host, queue);
    accepted++;
  }

  const hosts = [...byHost.entries()];
  let cursor = 0;

  const worker = async () => {
    while (cursor < hosts.length) {
      const [host, queue] = hosts[cursor++];
      let consecutiveFailures = 0;
      let lastRequestAt = 0;

      for (let i = 0; i < queue.length; i++) {
        const url = queue[i];

        if (consecutiveFailures >= HOST_FAILURE_LIMIT) {
          notChecked.push({
            url,
            reason: `${host} was unreachable; remaining URLs not checked`,
          });
          continue;
        }

        const sinceLastRequest = Date.now() - lastRequestAt;
        if (sinceLastRequest < PER_HOST_MIN_DELAY_MS) await sleep(PER_HOST_MIN_DELAY_MS - sinceLastRequest);

        lastRequestAt = Date.now();
        const result = await checkUrl(url, checkDeps);
        results.set(url, result);
        consecutiveFailures = result.verdict === 'unverified' ? consecutiveFailures + 1 : 0;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(GLOBAL_CONCURRENCY, hosts.length) }, worker),
  );

  return { results, notChecked };
}

/**
 * Convert external check results into findings, one per referencing link.
 */
export function externalFindings(
  externalUrls: ReadonlyMap<string, readonly ExtractedLink[]>,
  checked: CheckManyResult,
): Finding[] {
  const findings: Finding[] = [];

  const report = (
    url: string,
    reason: Finding['reason'],
    detail?: string,
    status?: number | null,
  ) => {
    for (const link of externalUrls.get(url) ?? []) {
      findings.push({
        link,
        targetKey: url,
        reason,
        httpStatus: status ?? undefined,
        detail,
      });
    }
  };

  for (const [url, result] of checked.results) {
    if (result.verdict === 'ok') continue;
    if (result.verdict === 'broken') {
      report(url, 'external_not_found', result.error, result.status);
    } else {
      report(url, 'external_unverified', result.error, result.status);
    }
  }

  for (const { url, reason } of checked.notChecked) {
    report(url, 'external_not_checked', reason);
  }

  return findings;
}

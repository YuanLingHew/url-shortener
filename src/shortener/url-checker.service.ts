import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'node:dns/promises';
import type { EnvironmentVariables } from '../config/env.validation.js';
import { isPrivateIp } from './ip-guard.js';

/** Decides whether a Destination is Accessible. Injected through URL_CHECKER so tests can stub it. */
export interface UrlChecker {
  /**
   * Resolves if the Destination is Accessible; otherwise throws `422 Unprocessable Entity`.
   *
   * @param url the normalised Destination
   */
  assertAccessible(url: string): Promise<void>;
}

/** DI token for the UrlChecker implementation. */
export const URL_CHECKER = Symbol('URL_CHECKER');

/** Resolves a hostname to every address it points at. Replaceable in tests. */
export type ResolveHost = (hostname: string) => Promise<string[]>;

/** Settings for {@link assertSafeTarget}. */
export interface TargetCheckOptions {
  /** The service's own hostname (from `BASE_URL`), already in {@link hostnameOf} form. */
  ownHostname: string;
  /** Skips the private-address check. Tests only (DESIGN.md §8). */
  allowPrivateTargets: boolean;
  /** Defaults to the OS resolver (`dns.lookup` with `all: true`). */
  resolveHost?: ResolveHost;
}

/**
 * Resolves a hostname with the OS resolver, the same way `fetch` will.
 *
 * @param hostname a hostname or IP literal, without brackets
 * @returns every address the hostname resolves to
 */
const resolveWithOs: ResolveHost = async (hostname) =>
  (await lookup(hostname, { all: true })).map(({ address }) => address);

/**
 * Extracts a URL's hostname in the form used for comparisons: lowercase, punycoded,
 * no IPv6 brackets, no trailing dot. Port and path are ignored.
 *
 * @param url an absolute URL
 * @returns the bare hostname
 */
export function hostnameOf(url: string): string {
  return new URL(url).hostname.replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
}

/**
 * Target-safety check (DESIGN.md §5 step 2): rejects a URL that points at the service itself,
 * whose host does not resolve, or whose host resolves to **any** private/internal address.
 * Exported so the reachability check can run it again on every redirect hop.
 *
 * @param url an absolute http(s) URL
 * @param options the service's own hostname, the test-only bypass and an optional resolver
 * @throws UnprocessableEntityException when the target is not safe to fetch
 */
export async function assertSafeTarget(
  url: string,
  options: TargetCheckOptions,
): Promise<void> {
  // short links must not point at other short links
  const hostname = hostnameOf(url);
  if (hostname === options.ownHostname) {
    throw new UnprocessableEntityException(
      'url must not point at this service',
    );
  }

  // unresolvable hosts are never Accessible
  const resolveHost = options.resolveHost ?? resolveWithOs;
  let addresses: string[];
  try {
    addresses = await resolveHost(hostname);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) {
    throw new UnprocessableEntityException(
      `url host could not be resolved: ${hostname}`,
    );
  }

  // one private address is enough: fetch may pick any of them
  if (!options.allowPrivateTargets && addresses.some(isPrivateIp)) {
    throw new UnprocessableEntityException(
      'url must not point at a private or internal address',
    );
  }
}

/** Most redirects followed before the Destination is rejected (DESIGN.md §5 step 3). */
export const MAX_REDIRECTS = 5;

/** Browser-like User-Agent: some sites refuse requests from default bot agents. */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Statuses that mean "look at the Location header". */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Settings for {@link assertAccessibleUrl}. */
export interface AccessibilityCheckOptions extends TargetCheckOptions {
  /** Time limit for the whole check, every hop included (`URL_CHECK_TIMEOUT_MS`). */
  timeoutMs: number;
}

/**
 * Applies the "what counts as accessible" table (DESIGN.md §5) to a final status.
 *
 * @param status the HTTP status of the last response
 * @returns false for `404`, `410` and `5xx`; true for everything else
 */
function isAccessibleStatus(status: number): boolean {
  return status !== 404 && status !== 410 && status < 500;
}

/**
 * Sends one hop of the check: `HEAD`, retried once as `GET` when the server does not support `HEAD`.
 * Redirects are not followed here.
 *
 * @param url the URL of this hop
 * @param signal aborts the request when the overall time limit runs out
 * @returns the response, with its body already discarded
 */
async function requestHop(url: string, signal: AbortSignal): Promise<Response> {
  const send = (method: 'HEAD' | 'GET') =>
    fetch(url, {
      method,
      redirect: 'manual',
      signal,
      headers: { 'user-agent': USER_AGENT },
    });

  // HEAD is cheapest; 405/501 means the server does not implement it
  let response = await send('HEAD');
  if (response.status === 405 || response.status === 501) {
    await response.body?.cancel();
    response = await send('GET');
  }

  // only the status and headers matter; drop the body so the socket is released
  await response.body?.cancel();
  return response;
}

/**
 * Resolves a redirect's `Location` against the URL that sent it.
 *
 * @param location the raw `Location` header (absolute or relative)
 * @param from the URL of the hop that redirected
 * @returns the absolute http(s) URL of the next hop
 * @throws UnprocessableEntityException when the location is malformed or not http(s)
 */
function nextHopUrl(location: string, from: string): string {
  let next: URL;
  try {
    next = new URL(location, from);
  } catch {
    throw new UnprocessableEntityException(
      'url redirected to a malformed address',
    );
  }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') {
    throw new UnprocessableEntityException(
      'url redirected to a non-http(s) address',
    );
  }
  return next.href;
}

/**
 * Follows the redirect chain hop by hop, running the target check before every request.
 *
 * @param url the Destination
 * @param options target-check settings
 * @param signal aborts in-flight requests when the time limit runs out
 * @throws UnprocessableEntityException when a hop is unsafe, the chain is too long or the final status is rejected
 */
async function followRedirects(
  url: string,
  options: TargetCheckOptions,
  signal: AbortSignal,
): Promise<void> {
  let current = url;
  for (let redirects = 0; ; redirects++) {
    // a public URL may redirect to an internal one, so every hop is checked (SSRF)
    await assertSafeTarget(current, options);
    const response = await requestHop(current, signal);

    // a redirect with a Location is followed; anything else is the final response
    const location = response.headers.get('location');
    if (REDIRECT_STATUSES.has(response.status) && location !== null) {
      if (redirects === MAX_REDIRECTS) {
        throw new UnprocessableEntityException(
          `url redirected more than ${MAX_REDIRECTS} times`,
        );
      }
      current = nextHopUrl(location, current);
      continue;
    }

    if (!isAccessibleStatus(response.status)) {
      throw new UnprocessableEntityException(
        `url is not accessible: it responded with ${response.status}`,
      );
    }
    return;
  }
}

/**
 * Reachability check (DESIGN.md §5 step 3): fetches the Destination with `HEAD` (falling back to `GET`),
 * follows up to {@link MAX_REDIRECTS} redirects by hand with the target check on every hop,
 * and judges the final status. The whole check is bounded by `timeoutMs`.
 *
 * @param url the normalised Destination
 * @param options target-check settings and the time limit
 * @throws UnprocessableEntityException when the Destination is not Accessible
 */
export async function assertAccessibleUrl(
  url: string,
  options: AccessibilityCheckOptions,
): Promise<void> {
  // one deadline for everything, DNS lookups included (they cannot be aborted, so race them)
  const signal = AbortSignal.timeout(options.timeoutMs);
  const deadline = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason as Error), {
      once: true,
    }),
  );

  try {
    await Promise.race([followRedirects(url, options, signal), deadline]);
  } catch (error) {
    if (error instanceof UnprocessableEntityException) throw error;

    // timeout
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new UnprocessableEntityException(
        `url did not respond within ${options.timeoutMs}ms`,
      );
    }

    // network failure: refused, reset, TLS error... (fetch puts the reason in `cause`)
    const cause = (error as { cause?: { code?: string; message?: string } })
      .cause;
    const reason = cause?.code ?? cause?.message ?? 'network error';
    throw new UnprocessableEntityException(
      `url could not be reached (${reason})`,
    );
  }
}

/** The real accessibility check: target safety and reachability (DESIGN.md §5 steps 2–3). */
@Injectable()
export class DefaultUrlChecker implements UrlChecker {
  private readonly options: AccessibilityCheckOptions;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.options = {
      ownHostname: hostnameOf(config.get('BASE_URL', { infer: true })),
      allowPrivateTargets: config.get('ALLOW_PRIVATE_TARGETS', { infer: true }),
      timeoutMs: config.get('URL_CHECK_TIMEOUT_MS', { infer: true }),
    };
  }

  /**
   * Resolves if the Destination is Accessible; otherwise throws `422`.
   *
   * @param url the normalised Destination
   */
  async assertAccessible(url: string): Promise<void> {
    await assertAccessibleUrl(url, this.options);
  }
}

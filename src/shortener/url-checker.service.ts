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

/**
 * The real accessibility check. M3: target safety only; the reachability request
 * (DESIGN.md §5 step 3) is added in M4.
 */
@Injectable()
export class DefaultUrlChecker implements UrlChecker {
  private readonly targetOptions: TargetCheckOptions;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.targetOptions = {
      ownHostname: hostnameOf(config.get('BASE_URL', { infer: true })),
      allowPrivateTargets: config.get('ALLOW_PRIVATE_TARGETS', { infer: true }),
    };
  }

  /**
   * Resolves if the Destination is safe to fetch; otherwise throws `422`.
   *
   * @param url the normalised Destination
   */
  async assertAccessible(url: string): Promise<void> {
    await assertSafeTarget(url, this.targetOptions);
  }
}

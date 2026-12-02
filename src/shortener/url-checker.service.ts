import { Injectable } from '@nestjs/common';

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

/**
 * Placeholder that accepts every Destination. The real target-safety and
 * reachability checks replace it in M3/M4 (DESIGN.md §5 steps 2–3).
 */
@Injectable()
export class PassThroughUrlChecker implements UrlChecker {
  async assertAccessible(): Promise<void> {}
}

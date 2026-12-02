import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { generateKey, KEY_PATTERN } from './key-generator.js';
import { LINK_REPOSITORY, type LinkRepository } from './link.repository.js';
import { URL_CHECKER, type UrlChecker } from './url-checker.service.js';

/** How many Keys to try before giving up on a collision (DESIGN.md §4.2). */
export const MAX_KEY_ATTEMPTS = 5;

/** A newly created Link, as returned to the controller. */
export interface ShortenResult {
  key: string;
  url: string;
}

/**
 * Creates Links and looks up their Destinations.
 */
@Injectable()
export class ShortenerService {
  constructor(
    @Inject(LINK_REPOSITORY) private readonly links: LinkRepository,
    @Inject(URL_CHECKER) private readonly urlChecker: UrlChecker,
  ) {}

  /**
   * Shortens a Destination: normalises it, checks it is Accessible, then saves it under a new Key.
   * Every call creates a new Link, even for a Destination that is already stored.
   *
   * @param url the Destination, already syntax-checked by the DTO
   * @returns the new Key and the normalised Destination
   */
  async shorten(url: string): Promise<ShortenResult> {
    const destination = this.normalise(url);

    // nothing is saved unless the check passes (throws 422)
    await this.urlChecker.assertAccessible(destination);

    // retry with a fresh Key on collision
    const link = { url: destination, createdAt: new Date().toISOString() };
    for (let attempt = 0; attempt < MAX_KEY_ATTEMPTS; attempt++) {
      const key = generateKey();
      if (await this.links.saveIfAbsent(key, link)) {
        return { key, url: destination };
      }
    }
    throw new InternalServerErrorException('Could not generate a unique key');
  }

  /**
   * Finds the Destination for a Key. Malformed Keys are rejected without a storage lookup.
   *
   * @param key the Key from the Short URL
   * @returns the Destination to redirect to
   */
  async getDestination(key: string): Promise<string> {
    if (!KEY_PATTERN.test(key)) throw new NotFoundException();

    const link = await this.links.find(key);
    if (!link) throw new NotFoundException();
    return link.url;
  }

  /**
   * Converts a Destination to its WHATWG form: punycode host, lowercase scheme and host,
   * percent-encoded path (DESIGN.md §5 step 1). Path and query case are kept.
   *
   * @param url the trimmed Destination
   * @returns the normalised Destination
   */
  private normalise(url: string): string {
    try {
      return new URL(url).href;
    } catch {
      throw new BadRequestException('url must be a valid URL');
    }
  }
}

import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module.js';

/** A stored Link, as kept in Redis under `link:{key}` (DESIGN.md §6). */
export interface Link {
  /** The Destination, already normalised. */
  url: string;
  /** ISO-8601 creation time. */
  createdAt: string;
}

/** Storage for Links. Injected through LINK_REPOSITORY so tests can swap in a fake. */
export interface LinkRepository {
  /**
   * Saves a Link only if its Key is not taken yet.
   *
   * @returns `true` if saved, `false` if the Key already exists
   */
  saveIfAbsent(key: string, link: Link): Promise<boolean>;

  /**
   * Looks up a Link by Key.
   *
   * @returns the Link, or `null` if the Key is unknown
   */
  find(key: string): Promise<Link | null>;
}

/** DI token for the LinkRepository implementation. */
export const LINK_REPOSITORY = Symbol('LINK_REPOSITORY');

/**
 * Redis-backed LinkRepository. Any Redis error becomes a `503`, so a Redis outage
 * fails the request instead of crashing the process.
 */
@Injectable()
export class RedisLinkRepository implements LinkRepository {
  private readonly logger = new Logger(RedisLinkRepository.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * Saves a Link with `SET link:{key} <json> NX`.
   *
   * @param key the new Key
   * @param link the Link to store
   * @returns `true` if saved, `false` if the Key already exists
   */
  async saveIfAbsent(key: string, link: Link): Promise<boolean> {
    // NX: check and write in one atomic step, so two requests can't claim the same Key
    const result = await this.run(() =>
      this.redis.set(this.redisKey(key), JSON.stringify(link), 'NX'),
    );
    return result === 'OK';
  }

  /**
   * Reads a Link with `GET link:{key}`.
   *
   * @param key the Key to look up
   * @returns the Link, or `null` if the Key is unknown
   */
  async find(key: string): Promise<Link | null> {
    const raw = await this.run(() => this.redis.get(this.redisKey(key)));
    return raw === null ? null : (JSON.parse(raw) as Link);
  }

  /**
   * Builds the Redis key for a Link.
   *
   * @param key the Link's Key
   * @returns the namespaced Redis key, `link:{key}`
   */
  private redisKey(key: string): string {
    return `link:${key}`;
  }

  /**
   * Runs a Redis command and maps any failure to `503 Service Unavailable`.
   *
   * @param command the Redis call to run
   * @returns the command's result
   */
  private async run<T>(command: () => Promise<T>): Promise<T> {
    try {
      return await command();
    } catch (err) {
      this.logger.error(`Redis command failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Storage is unavailable');
    }
  }
}

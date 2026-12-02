import {
  Global,
  Inject,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { EnvironmentVariables } from '../config/env.validation.js';

/** DI token for the shared ioredis client. */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/**
 * Creates the Redis client and waits until it is connected.
 * Rejects if Redis can't be reached, so the app fails at startup instead of on the first request.
 *
 * @param config validated app configuration, used for `REDIS_URL`
 * @returns a connected ioredis client
 */
async function createRedisClient(
  config: ConfigService<EnvironmentVariables, true>,
): Promise<Redis> {
  const logger = new Logger('Redis');

  // lazyConnect so the first connection error surfaces here instead of retrying in the background.
  // While Redis is down at runtime, fail commands right away (-> 503) instead of queueing them,
  // and cap how long a command sent just before an outage can hang.
  const client = new Redis(config.get('REDIS_URL', { infer: true }), {
    lazyConnect: true,
    enableOfflineQueue: false,
    commandTimeout: 2000,
  });
  // keep the last socket error: connect() itself only rejects with "Connection is closed"
  let lastError = '';
  client.on('error', (err: NodeJS.ErrnoException) => {
    // ECONNREFUSED can arrive as an AggregateError with an empty message
    lastError = err.message || err.code || err.name;
    logger.error(lastError);
  });

  try {
    await client.connect();
  } catch (err) {
    client.disconnect();
    throw new Error(
      `Could not connect to Redis: ${lastError || (err as Error).message}`,
    );
  }
  return client;
}

/**
 * Provides `REDIS_CLIENT` app-wide and closes the connection on shutdown.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: createRedisClient,
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * Sends `QUIT` so pending commands finish before the connection closes.
   * If Redis is already gone, drops the connection instead so shutdown doesn't fail.
   */
  async onApplicationShutdown(): Promise<void> {
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}

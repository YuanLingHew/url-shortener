import { INestApplication } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import { configureApp } from '../src/configure-app.js';

/** A running app wired to its own throwaway Redis container. */
export interface TestApp {
  app: INestApplication;
  redis: StartedRedisContainer;
  /** Closes the app (quits the Redis client) and stops the container. */
  close: () => Promise<void>;
}

/**
 * Starts a Redis container, points the app at it, and boots the full Nest app
 * with the same global setup as `main.ts`. Call `close()` in `afterAll`.
 *
 * @param override optional hook to replace providers (e.g. stub `UrlChecker`) before compiling
 * @returns the initialised app, the Redis container and a teardown function
 */
export async function createTestApp(
  override?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
): Promise<TestApp> {
  // real Redis, isolated per test file
  const redis = await new RedisContainer('redis:7-alpine').start();

  // ConfigModule.forRoot validates env when app.module.ts is first imported, so set env
  // first and import afterwards. BASE_URL must be set explicitly: Vite defaults it to '/'.
  process.env.REDIS_URL = redis.getConnectionUrl();
  process.env.BASE_URL = 'http://short.test';
  const { AppModule } = await import('../src/app.module.js');

  // build the app, letting the caller swap providers
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (override) builder = override(builder);
  const moduleRef = await builder.compile();

  const app = configureApp(moduleRef.createNestApplication());
  await app.init();

  return {
    app,
    redis,
    close: async () => {
      await app.close();
      await redis.stop();
    },
  };
}

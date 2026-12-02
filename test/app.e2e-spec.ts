import { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import { createTestApp, TestApp } from './test-app.js';

describe('App bootstrap (e2e)', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp?.close();
  });

  it('boots against the Testcontainers Redis and REDIS_CLIENT answers PING', async () => {
    const redis = testApp.app.get<Redis>(REDIS_CLIENT);
    await expect(redis.ping()).resolves.toBe('PONG');
  });
});

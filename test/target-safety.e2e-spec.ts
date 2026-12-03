import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import { createTestApp, TestApp } from './test-app.js';

// Real UrlChecker, not stubbed. Every case here is rejected before any request leaves the machine:
// the own-host check runs before DNS, and IP literals resolve without a network lookup.
describe('Target safety with the real UrlChecker (e2e)', () => {
  let testApp: TestApp;
  let server: App;
  let redis: Redis;

  beforeAll(async () => {
    // never let a local .env turn the private-address guard off here
    process.env.ALLOW_PRIVATE_TARGETS = 'false';
    testApp = await createTestApp();
    server = (testApp.app as INestApplication<App>).getHttpServer();
    redis = testApp.app.get<Redis>(REDIS_CLIENT);
  });

  afterAll(async () => {
    await testApp?.close();
  });

  it.each([
    ['cloud metadata', 'http://169.254.169.254/latest/meta-data/'],
    ['RFC 1918', 'http://10.0.0.1/'],
    ['loopback', 'http://127.0.0.1:6379/'],
  ])('returns 422 for a %s address and stores nothing', async (_case, url) => {
    const res = await request(server)
      .post('/shorten_url/')
      .send({ url })
      .expect(422);

    expect(res.body.message).toBe(
      'url must not point at a private or internal address',
    );
    expect(await redis.keys('link:*')).toEqual([]);
  });

  it('returns 422 for a Short URL of this service (BASE_URL host)', async () => {
    const res = await request(server)
      .post('/shorten_url/')
      .send({ url: 'http://SHORT.test/shorten_url/aB3xY9z' })
      .expect(422);

    expect(res.body.message).toBe('url must not point at this service');
    expect(await redis.keys('link:*')).toEqual([]);
  });

  it('returns 400 for localhost: the DTO requires a TLD, so the target check never runs', async () => {
    await request(server)
      .post('/shorten_url/')
      .send({ url: 'http://localhost:6379/' })
      .expect(400);
  });
});

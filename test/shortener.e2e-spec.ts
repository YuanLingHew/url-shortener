import {
  type INestApplication,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import {
  URL_CHECKER,
  type UrlChecker,
} from '../src/shortener/url-checker.service.js';
import { createTestApp, TestApp } from './test-app.js';

/**
 * Stub so e2e tests never call the internet. Accepts every Destination unless a test
 * queues a rejection with `mockRejectedValueOnce`.
 */
const urlChecker = {
  assertAccessible: vi.fn<UrlChecker['assertAccessible']>(async () => {}),
};

describe('Shortener (e2e)', () => {
  let testApp: TestApp;
  let server: App;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder.overrideProvider(URL_CHECKER).useValue(urlChecker),
    );
    server = (testApp.app as INestApplication<App>).getHttpServer();
  });

  afterAll(async () => {
    await testApp?.close();
  });

  /**
   * Shortens a Destination and expects success.
   *
   * @param url the Destination to post
   * @returns the response body
   */
  async function shorten(url: string) {
    const res = await request(server)
      .post('/shorten_url/')
      .send({ url })
      .expect(201);
    return res.body as { key: string; shortUrl: string; url: string };
  }

  describe('POST /shorten_url/', () => {
    it('returns 201 with key, shortUrl and url, and stores the Link', async () => {
      const body = await shorten('https://www.instagram.com/p/abc123/');

      expect(body.key).toMatch(/^[0-9A-Za-z]{7}$/);
      expect(body).toEqual({
        key: body.key,
        shortUrl: `http://short.test/shorten_url/${body.key}`,
        url: 'https://www.instagram.com/p/abc123/',
      });

      const redis = testApp.app.get<Redis>(REDIS_CLIENT);
      const stored = JSON.parse((await redis.get(`link:${body.key}`))!);
      expect(stored.url).toBe('https://www.instagram.com/p/abc123/');
      expect(new Date(stored.createdAt).toISOString()).toBe(stored.createdAt);
    });

    it('trims whitespace and stores the normalised form', async () => {
      const body = await shorten('  HTTPS://Example.COM  ');
      expect(body.url).toBe('https://example.com/');
    });

    it('stores an IDN host in punycode form', async () => {
      const body = await shorten('https://bücher.example/Path?Q=1');
      expect(body.url).toBe('https://xn--bcher-kva.example/Path?Q=1');
    });

    it.each<[string, object]>([
      ['url is missing', {}],
      ['url is not a string', { url: 123 }],
      ['url is empty', { url: '   ' }],
      ['scheme is ftp', { url: 'ftp://example.com/file' }],
      ['url is not a URL', { url: 'not a url' }],
      ['scheme is missing', { url: 'example.com' }],
      ['host has no TLD', { url: 'http://localhost:3000/' }],
      ['url has credentials', { url: 'https://user:pass@example.com/' }],
      [
        'url is longer than 2048 chars',
        { url: `https://example.com/${'a'.repeat(2048)}` },
      ],
      ['body has an extra field', { url: 'https://example.com/', extra: 1 }],
    ])('returns 400 when %s', async (_case, body) => {
      await request(server).post('/shorten_url/').send(body).expect(400);
    });

    it('returns 400 for malformed JSON', async () => {
      await request(server)
        .post('/shorten_url/')
        .set('Content-Type', 'application/json')
        .send('{"url": ')
        .expect(400);
    });

    it('returns 400 for a non-JSON body', async () => {
      await request(server)
        .post('/shorten_url/')
        .set('Content-Type', 'text/plain')
        .send('https://example.com/')
        .expect(400);
    });

    it('returns 422 and stores nothing when the Destination is not Accessible', async () => {
      const redis = testApp.app.get<Redis>(REDIS_CLIENT);
      await redis.flushdb();
      urlChecker.assertAccessible.mockRejectedValueOnce(
        new UnprocessableEntityException(
          'url must not point at a private or internal address',
        ),
      );

      const res = await request(server)
        .post('/shorten_url/')
        .send({ url: 'http://169.254.169.254/latest/meta-data/' })
        .expect(422);

      expect(res.body.message).toBe(
        'url must not point at a private or internal address',
      );
      expect(await redis.keys('link:*')).toEqual([]);
    });

    it('creates two different Keys for the same Destination, both redirecting', async () => {
      const url = 'https://example.com/same';
      const first = await shorten(url);
      const second = await shorten(url);

      expect(first.key).not.toBe(second.key);
      for (const { key } of [first, second]) {
        await request(server)
          .get(`/shorten_url/${key}`)
          .expect(302)
          .expect('Location', url);
      }
    });
  });

  describe('GET /shorten_url/:key', () => {
    it('redirects with 302, Location and Cache-Control: no-store', async () => {
      const { key, url } = await shorten('https://example.com/Some/Path?x=1');

      await request(server)
        .get(`/shorten_url/${key}`)
        .expect(302)
        .expect('Location', url)
        .expect('Cache-Control', 'no-store');
    });

    it('returns 404 for an unknown Key', async () => {
      await request(server).get('/shorten_url/zzzzzzz').expect(404);
    });

    it.each(['abc', 'aB3xY9z1', 'aB3-Y9z', '%2e%2e%2fetc%2fpasswd'])(
      'returns 404 for the malformed Key %s',
      async (key) => {
        await request(server).get(`/shorten_url/${key}`).expect(404);
      },
    );
  });
});

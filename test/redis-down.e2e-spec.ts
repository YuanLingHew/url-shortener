import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  URL_CHECKER,
  type UrlChecker,
} from '../src/shortener/url-checker.service.js';
import { createTestApp, TestApp } from './test-app.js';

const acceptAll: UrlChecker = { assertAccessible: async () => {} };

// separate file: stopping Redis would break every other test sharing the container
describe('Redis down at runtime (e2e)', () => {
  let testApp: TestApp;
  let server: App;

  beforeAll(async () => {
    testApp = await createTestApp((builder) =>
      builder.overrideProvider(URL_CHECKER).useValue(acceptAll),
    );
    server = (testApp.app as INestApplication<App>).getHttpServer();
    await testApp.redis.stop();
  });

  afterAll(async () => {
    // the container is already stopped; only the app needs closing
    await testApp?.app.close();
  });

  it('POST returns 503', async () => {
    await request(server)
      .post('/shorten_url/')
      .send({ url: 'https://example.com/' })
      .expect(503);
  });

  it('GET returns 503 and the process keeps serving', async () => {
    await request(server).get('/shorten_url/aB3xY9z').expect(503);
    await request(server).get('/shorten_url/aB3xY9z').expect(503);
  });
});

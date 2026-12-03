import { UnprocessableEntityException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { lookup } from 'node:dns/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { EnvironmentVariables } from '../config/env.validation.js';
import {
  type AccessibilityCheckOptions,
  assertAccessibleUrl,
  assertSafeTarget,
  DefaultUrlChecker,
  MAX_REDIRECTS,
  hostnameOf,
  type ResolveHost,
  type TargetCheckOptions,
} from './url-checker.service.js';

/**
 * Fake resolver backed by a fixed table, so no test depends on real DNS.
 *
 * @param table hostname → addresses; unknown hostnames fail like ENOTFOUND
 * @returns a ResolveHost
 */
function fakeResolver(table: Record<string, string[]>): ResolveHost {
  return async (hostname) => {
    const addresses = table[hostname];
    if (!addresses)
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return addresses;
  };
}

const PUBLIC_HOSTS = {
  'example.com': ['93.184.216.34'],
  'dual.example.com': ['93.184.216.34', '2606:2800:220:1::1'],
  'sneaky.example.com': ['93.184.216.34', '10.0.0.5'],
  'internal.example.com': ['192.168.0.10'],
};

/**
 * Builds target-check options with sensible test defaults.
 *
 * @param overrides fields to replace
 * @returns the options
 */
function options(
  overrides: Partial<TargetCheckOptions> = {},
): TargetCheckOptions {
  return {
    ownHostname: 'short.test',
    allowPrivateTargets: false,
    resolveHost: fakeResolver(PUBLIC_HOSTS),
    ...overrides,
  };
}

/**
 * Expects the target check to reject with 422 and a message matching `message`.
 *
 * @param url the URL to check
 * @param opts check options
 * @param message expected message fragment
 */
async function expectRejected(
  url: string,
  opts: TargetCheckOptions,
  message: RegExp,
) {
  const error = await assertSafeTarget(url, opts).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UnprocessableEntityException);
  expect((error as Error).message).toMatch(message);
}

describe('hostnameOf', () => {
  it.each([
    ['https://Example.COM:8443/path', 'example.com'],
    ['http://example.com./', 'example.com'],
    ['http://[::1]:3000/', '::1'],
    ['https://bücher.example/', 'xn--bcher-kva.example'],
  ])('%s → %s', (url, hostname) => {
    expect(hostnameOf(url)).toBe(hostname);
  });
});

describe('assertSafeTarget', () => {
  describe('with the real OS resolver (no network: loopback names and IP literals only)', () => {
    const real = () => options({ resolveHost: undefined });

    it.each([
      'http://localhost:6379/',
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
    ])('rejects %s as private', async (url) => {
      await expectRejected(url, real(), /private or internal/);
    });
  });

  it('accepts a host whose addresses are all public', async () => {
    await expect(
      assertSafeTarget('https://example.com/a', options()),
    ).resolves.toBeUndefined();
    await expect(
      assertSafeTarget('https://dual.example.com/', options()),
    ).resolves.toBeUndefined();
  });

  it('rejects a host when any one of its addresses is private', async () => {
    await expectRejected(
      'https://sneaky.example.com/',
      options(),
      /private or internal/,
    );
    await expectRejected(
      'https://internal.example.com/',
      options(),
      /private or internal/,
    );
  });

  it.each([
    'http://short.test/shorten_url/aB3xY9z',
    'https://SHORT.test:8443/other',
    'http://short.test./',
  ])('rejects the service own host: %s', async (url) => {
    const resolveHost = vi.fn(fakeResolver(PUBLIC_HOSTS));
    await expectRejected(url, options({ resolveHost }), /this service/);
    expect(resolveHost).not.toHaveBeenCalled();
  });

  it('rejects an unresolvable host', async () => {
    await expectRejected(
      'https://does-not-exist.example/',
      options(),
      /could not be resolved/,
    );
  });

  it('rejects a host that resolves to no addresses', async () => {
    await expectRejected(
      'https://empty.example/',
      options({ resolveHost: async () => [] }),
      /could not be resolved/,
    );
  });

  describe('with ALLOW_PRIVATE_TARGETS=true', () => {
    it('accepts private addresses', async () => {
      await expect(
        assertSafeTarget(
          'https://internal.example.com/',
          options({ allowPrivateTargets: true }),
        ),
      ).resolves.toBeUndefined();
    });

    it('still rejects the service own host and unresolvable hosts', async () => {
      const opts = options({ allowPrivateTargets: true });
      await expectRejected('http://short.test/', opts, /this service/);
      await expectRejected(
        'https://does-not-exist.example/',
        opts,
        /could not be resolved/,
      );
    });
  });
});

/**
 * In-process HTTP server standing in for Destinations, so the reachability tests never call the internet.
 * Routes:
 * - `/ok` → 200
 * - `/status/{code}` → that status
 * - `/no-head` → 405 to HEAD, 200 to GET
 * - `/slow` → never answers
 * - `/hang-up` → drops the connection
 * - `/redirect/{n}` → a chain of n redirects ending at `/ok`
 * - `/relative` → redirects to the relative location `ok`
 * - `/to?location={url}` → redirects to any location
 */
let server: Server;
let base: string;
const methodsSeen: string[] = [];

/**
 * Routes one request to the canned responses listed above.
 *
 * @param req the incoming request
 * @param res the response to write
 */
function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://test.invalid');
  const [, first, second] = url.pathname.split('/');
  methodsSeen.push(`${req.method} ${url.pathname}`);

  // redirect helper
  const redirect = (location: string) => {
    res.writeHead(302, { location }).end();
  };

  switch (first) {
    case 'ok':
      return res.writeHead(200).end('ok');
    case 'status':
      return res.writeHead(Number(second)).end();
    case 'no-head':
      return res.writeHead(req.method === 'HEAD' ? 405 : 200).end();
    case 'slow':
      return; // never respond; the client's timeout must fire
    case 'hang-up':
      return req.socket.destroy();
    case 'redirect': {
      const n = Number(second);
      return redirect(n > 1 ? `/redirect/${n - 1}` : '/ok');
    }
    case 'relative':
      return redirect('ok');
    case 'to':
      return redirect(url.searchParams.get('location') ?? '/ok');
    default:
      return res.writeHead(404).end();
  }
}

beforeAll(async () => {
  server = createServer(route);
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  // `/slow` leaves sockets open; close them so the server can stop
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  methodsSeen.length = 0;
});

describe('assertAccessibleUrl', () => {
  /**
   * Builds options for checks against the local test server (private targets allowed).
   *
   * @param overrides fields to replace
   * @returns the options
   */
  function local(
    overrides: Partial<AccessibilityCheckOptions> = {},
  ): AccessibilityCheckOptions {
    return {
      ownHostname: 'short.test',
      allowPrivateTargets: true,
      timeoutMs: 2000,
      ...overrides,
    };
  }

  /**
   * Expects the reachability check to reject with 422 and a message matching `message`.
   *
   * @param path path on the test server
   * @param message expected message fragment
   * @param opts check options
   */
  async function expectInaccessible(
    path: string,
    message: RegExp,
    opts = local(),
  ) {
    const error = await assertAccessibleUrl(`${base}${path}`, opts).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as Error).message).toMatch(message);
  }

  describe('final status (DESIGN.md §5 "what counts as accessible")', () => {
    it.each([
      '/ok',
      '/status/204',
      '/status/401',
      '/status/403',
      '/status/429',
    ])('%s → accessible', async (path) => {
      await expect(
        assertAccessibleUrl(`${base}${path}`, local()),
      ).resolves.toBeUndefined();
    });

    it.each(['/status/404', '/status/410', '/status/500', '/status/503'])(
      '%s → rejected',
      async (path) => {
        await expectInaccessible(path, /responded with \d{3}/);
      },
    );

    it('treats a 3xx without a Location header as a final, accessible response', async () => {
      await expect(
        assertAccessibleUrl(`${base}/status/304`, local()),
      ).resolves.toBeUndefined();
    });
  });

  describe('request method', () => {
    it('sends HEAD only when the server supports it', async () => {
      await assertAccessibleUrl(`${base}/ok`, local());
      expect(methodsSeen).toEqual(['HEAD /ok']);
    });

    it('falls back to GET when HEAD gets 405', async () => {
      await assertAccessibleUrl(`${base}/no-head`, local());
      expect(methodsSeen).toEqual(['HEAD /no-head', 'GET /no-head']);
    });

    it('falls back to GET when HEAD gets 501, and judges the GET response', async () => {
      await expectInaccessible('/status/501', /responded with 501/);
      expect(methodsSeen).toEqual(['HEAD /status/501', 'GET /status/501']);
    });
  });

  describe('redirects', () => {
    it(`follows up to ${MAX_REDIRECTS} redirects`, async () => {
      await expect(
        assertAccessibleUrl(`${base}/redirect/${MAX_REDIRECTS}`, local()),
      ).resolves.toBeUndefined();
    });

    it(`rejects a chain longer than ${MAX_REDIRECTS} redirects`, async () => {
      await expectInaccessible(
        `/redirect/${MAX_REDIRECTS + 1}`,
        /redirected more than 5 times/,
      );
    });

    it('resolves a relative Location against the redirecting URL', async () => {
      await assertAccessibleUrl(`${base}/relative`, local());
      expect(methodsSeen).toEqual(['HEAD /relative', 'HEAD /ok']);
    });

    it('judges the status at the end of the chain', async () => {
      await expectInaccessible(
        `/to?location=${encodeURIComponent('/status/404')}`,
        /responded with 404/,
      );
    });

    it('rejects a redirect to a non-http(s) address', async () => {
      await expectInaccessible(
        `/to?location=${encodeURIComponent('ftp://example.com/')}`,
        /non-http\(s\)/,
      );
    });

    it('rejects a redirect to the service own host without fetching it', async () => {
      await expectInaccessible(
        `/to?location=${encodeURIComponent('http://short.test/aB3xY9z')}`,
        /this service/,
      );
    });

    describe('with the private-address guard on', () => {
      // pretend the test server is public so the first hop passes; every other host uses the real OS resolver
      const testServerIsPublic: ResolveHost = async (hostname) =>
        hostname === '127.0.0.1'
          ? ['93.184.216.34']
          : (await lookup(hostname, { all: true })).map((a) => a.address);
      const guarded = () =>
        local({ allowPrivateTargets: false, resolveHost: testServerIsPublic });

      it('accepts a public target', async () => {
        await expect(
          assertAccessibleUrl(`${base}/ok`, guarded()),
        ).resolves.toBeUndefined();
      });

      it.each(['http://10.0.0.1/', 'http://169.254.169.254/latest/meta-data/'])(
        'rejects a redirect to %s before requesting it',
        async (location) => {
          await expectInaccessible(
            `/to?location=${encodeURIComponent(location)}`,
            /private or internal/,
            guarded(),
          );
          expect(methodsSeen).toHaveLength(1);
        },
      );
    });
  });

  describe('failures', () => {
    it('rejects a slow Destination once the time limit runs out', async () => {
      const started = Date.now();
      await expectInaccessible(
        '/slow',
        /did not respond within 200ms/,
        local({ timeoutMs: 200 }),
      );
      expect(Date.now() - started).toBeLessThan(1500);
    });

    it('rejects when the connection drops', async () => {
      await expectInaccessible('/hang-up', /could not be reached/);
    });

    it('rejects an unresolvable host', async () => {
      const error = await assertAccessibleUrl(
        'https://does-not-exist.example/',
        local({ resolveHost: fakeResolver({}) }),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect((error as Error).message).toMatch(/could not be resolved/);
    });
  });
});

describe('DefaultUrlChecker', () => {
  /**
   * Builds a checker from a fake config.
   *
   * @param env config values
   * @returns the checker
   */
  function checker(env: Partial<EnvironmentVariables>) {
    const config = {
      get: (key: keyof EnvironmentVariables) => env[key],
    } as unknown as ConfigService<EnvironmentVariables, true>;
    return new DefaultUrlChecker(config);
  }

  it('rejects the BASE_URL host and private targets with 422', async () => {
    const urlChecker = checker({
      BASE_URL: 'https://Sho.rt/',
      ALLOW_PRIVATE_TARGETS: false,
      URL_CHECK_TIMEOUT_MS: 2000,
    });

    await expect(
      urlChecker.assertAccessible('https://sho.rt/aB3xY9z'),
    ).rejects.toThrow(/this service/);
    await expect(urlChecker.assertAccessible(`${base}/ok`)).rejects.toThrow(
      /private or internal/,
    );
  });

  it('checks reachability when ALLOW_PRIVATE_TARGETS is true', async () => {
    const urlChecker = checker({
      BASE_URL: 'http://localhost:3000',
      ALLOW_PRIVATE_TARGETS: true,
      URL_CHECK_TIMEOUT_MS: 2000,
    });

    await expect(
      urlChecker.assertAccessible(`${base}/ok`),
    ).resolves.toBeUndefined();
    await expect(
      urlChecker.assertAccessible(`${base}/status/404`),
    ).rejects.toThrow(/responded with 404/);
  });

  it('uses URL_CHECK_TIMEOUT_MS as the time limit', async () => {
    const urlChecker = checker({
      BASE_URL: 'http://localhost:3000',
      ALLOW_PRIVATE_TARGETS: true,
      URL_CHECK_TIMEOUT_MS: 150,
    });
    await expect(urlChecker.assertAccessible(`${base}/slow`)).rejects.toThrow(
      /within 150ms/,
    );
  });
});

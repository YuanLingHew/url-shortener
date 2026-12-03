import { UnprocessableEntityException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation.js';
import {
  assertSafeTarget,
  DefaultUrlChecker,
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
    });

    await expect(
      urlChecker.assertAccessible('https://sho.rt/aB3xY9z'),
    ).rejects.toThrow(/this service/);
    await expect(
      urlChecker.assertAccessible('http://127.0.0.1:8080/'),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('accepts private targets only when ALLOW_PRIVATE_TARGETS is true', async () => {
    const urlChecker = checker({
      BASE_URL: 'http://localhost:3000',
      ALLOW_PRIVATE_TARGETS: true,
    });
    await expect(
      urlChecker.assertAccessible('http://127.0.0.1:8080/'),
    ).resolves.toBeUndefined();
  });
});

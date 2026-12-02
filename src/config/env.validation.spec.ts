import { validateEnv } from './env.validation.js';

describe('validateEnv', () => {
  it('applies the DESIGN.md §8 defaults when nothing is set', () => {
    expect(validateEnv({})).toEqual({
      PORT: 3000,
      BASE_URL: 'http://localhost:3000',
      REDIS_URL: 'redis://localhost:6379',
      URL_CHECK_TIMEOUT_MS: 5000,
      ALLOW_PRIVATE_TARGETS: false,
    });
  });

  it('converts string values to numbers and booleans', () => {
    const env = validateEnv({
      PORT: '8080',
      URL_CHECK_TIMEOUT_MS: '1500',
      ALLOW_PRIVATE_TARGETS: 'true',
    });
    expect(env.PORT).toBe(8080);
    expect(env.URL_CHECK_TIMEOUT_MS).toBe(1500);
    expect(env.ALLOW_PRIVATE_TARGETS).toBe(true);
  });

  it('only returns the validated variables', () => {
    expect(validateEnv({ PATH: '/usr/bin' })).not.toHaveProperty('PATH');
  });

  it.each([
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['BASE_URL', 'not a url'],
    ['BASE_URL', 'ftp://example.com'],
    ['REDIS_URL', 'http://localhost:6379'],
    ['URL_CHECK_TIMEOUT_MS', '0'],
    ['ALLOW_PRIVATE_TARGETS', 'yes'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => validateEnv({ [name]: value })).toThrow(
      /Invalid environment configuration/,
    );
  });
});

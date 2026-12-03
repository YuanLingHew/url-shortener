import {
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { generateKey } from './key-generator.js';
import type { Link, LinkRepository } from './link.repository.js';
import { MAX_KEY_ATTEMPTS, ShortenerService } from './shortener.service.js';
import type { UrlChecker } from './url-checker.service.js';

// real generator by default; a test can queue fixed Keys with mockReturnValueOnce
vi.mock('./key-generator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./key-generator.js')>();
  return { ...actual, generateKey: vi.fn(actual.generateKey) };
});

/** In-memory LinkRepository that can pretend the first N Keys it sees are already taken. */
class FakeLinkRepository implements LinkRepository {
  readonly links = new Map<string, Link>();
  readonly attemptedKeys: string[] = [];

  constructor(private collisionsLeft = 0) {}

  async saveIfAbsent(key: string, link: Link): Promise<boolean> {
    this.attemptedKeys.push(key);
    if (this.collisionsLeft > 0) {
      this.collisionsLeft--;
      return false;
    }
    if (this.links.has(key)) return false;
    this.links.set(key, link);
    return true;
  }

  async find(key: string): Promise<Link | null> {
    return this.links.get(key) ?? null;
  }
}

const passingChecker: UrlChecker = { assertAccessible: async () => {} };

describe('ShortenerService', () => {
  describe('shorten', () => {
    it('saves a normalised Destination under a new Key', async () => {
      const repo = new FakeLinkRepository();
      const service = new ShortenerService(repo, passingChecker);

      const result = await service.shorten('HTTPS://Example.COM');

      expect(result.url).toBe('https://example.com/');
      expect(repo.links.get(result.key)?.url).toBe('https://example.com/');
    });

    it('retries with a fresh Key after a collision', async () => {
      const repo = new FakeLinkRepository(2);
      const service = new ShortenerService(repo, passingChecker);

      const result = await service.shorten('https://example.com/');

      expect(repo.attemptedKeys).toHaveLength(3);
      expect(result.key).toBe(repo.attemptedKeys[2]);
      expect(repo.links.size).toBe(1);
    });

    it('retries when the generator repeats a Key that is already stored, leaving the old Link alone', async () => {
      const repo = new FakeLinkRepository();
      const existing = { url: 'https://old.example/', createdAt: 'then' };
      repo.links.set('aaaaaaa', existing);
      vi.mocked(generateKey)
        .mockReturnValueOnce('aaaaaaa')
        .mockReturnValueOnce('aaaaaaa')
        .mockReturnValueOnce('bbbbbbb');
      const service = new ShortenerService(repo, passingChecker);

      const result = await service.shorten('https://example.com/');

      expect(result.key).toBe('bbbbbbb');
      expect(repo.attemptedKeys).toEqual(['aaaaaaa', 'aaaaaaa', 'bbbbbbb']);
      expect(repo.links.get('aaaaaaa')).toBe(existing);
    });

    it('fails with 500 once every attempt collides', async () => {
      const repo = new FakeLinkRepository(MAX_KEY_ATTEMPTS);
      const service = new ShortenerService(repo, passingChecker);

      await expect(service.shorten('https://example.com/')).rejects.toThrow(
        InternalServerErrorException,
      );
      expect(repo.attemptedKeys).toHaveLength(MAX_KEY_ATTEMPTS);
      expect(repo.links.size).toBe(0);
    });

    it('saves nothing when the Destination is not Accessible', async () => {
      const repo = new FakeLinkRepository();
      const failingChecker: UrlChecker = {
        assertAccessible: async () => {
          throw new UnprocessableEntityException('not accessible');
        },
      };
      const service = new ShortenerService(repo, failingChecker);

      await expect(service.shorten('https://example.com/')).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(repo.attemptedKeys).toHaveLength(0);
    });
  });

  describe('getDestination', () => {
    it('returns the Destination of a known Key', async () => {
      const repo = new FakeLinkRepository();
      const service = new ShortenerService(repo, passingChecker);
      const { key } = await service.shorten('https://example.com/a');

      await expect(service.getDestination(key)).resolves.toBe(
        'https://example.com/a',
      );
    });

    it('throws 404 for an unknown Key', async () => {
      const service = new ShortenerService(
        new FakeLinkRepository(),
        passingChecker,
      );
      await expect(service.getDestination('aB3xY9z')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws 404 for a malformed Key without querying storage', async () => {
      const repo = new FakeLinkRepository();
      const find = vi.spyOn(repo, 'find');
      const service = new ShortenerService(repo, passingChecker);

      await expect(service.getDestination('../etc')).rejects.toThrow(
        NotFoundException,
      );
      expect(find).not.toHaveBeenCalled();
    });
  });
});

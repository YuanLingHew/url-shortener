import { Injectable } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { RedisModule } from './redis.module.js';

/** Class-typed dependency with no @Inject, so it only resolves through decorator metadata. */
@Injectable()
class NeedsConfig {
  constructor(readonly config: ConfigService) {}
}

describe('RedisModule', () => {
  it('fails at startup when Redis is unreachable', async () => {
    const compile = Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ REDIS_URL: 'redis://127.0.0.1:1' })],
        }),
        RedisModule,
      ],
    }).compile();

    await expect(compile).rejects.toThrow(/Could not connect to Redis/);
  });
});

describe('Vitest decorator metadata', () => {
  it('lets Nest resolve constructor params by type (see CLAUDE.md Gotchas)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ ignoreEnvFile: true })],
      providers: [NeedsConfig],
    }).compile();

    expect(moduleRef.get(NeedsConfig).config).toBeInstanceOf(ConfigService);
  });
});

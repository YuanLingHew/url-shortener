import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env.validation.js';
import { RedisModule } from './redis/redis.module.js';
import { ShortenerModule } from './shortener/shortener.module.js';

/**
 * Root module: validated config, the shared Redis client and the shortener endpoints.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    RedisModule,
    ShortenerModule,
  ],
})
export class AppModule {}

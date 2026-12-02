import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env.validation.js';
import { RedisModule } from './redis/redis.module.js';

/**
 * Root module: validated config and the shared Redis client.
 * The shortener module is added in M2.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    RedisModule,
  ],
})
export class AppModule {}

import { Module } from '@nestjs/common';
import { LINK_REPOSITORY, RedisLinkRepository } from './link.repository.js';
import { ShortenerController } from './shortener.controller.js';
import { ShortenerService } from './shortener.service.js';
import { PassThroughUrlChecker, URL_CHECKER } from './url-checker.service.js';

/**
 * Shorten and redirect endpoints. Storage and the accessibility check are bound
 * to DI tokens so tests can replace them.
 */
@Module({
  controllers: [ShortenerController],
  providers: [
    ShortenerService,
    { provide: LINK_REPOSITORY, useClass: RedisLinkRepository },
    { provide: URL_CHECKER, useClass: PassThroughUrlChecker },
  ],
})
export class ShortenerModule {}

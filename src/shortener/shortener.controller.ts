import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import type { EnvironmentVariables } from '../config/env.validation.js';
import { ShortenUrlDto } from './dto/shorten-url.dto.js';
import { ShortenerService } from './shortener.service.js';

/** Route prefix shared by both endpoints and the Short URL. */
const ROUTE = 'shorten_url';

/** Response body for `POST /shorten_url/` (DESIGN.md §3.1). */
export interface ShortenResponse {
  key: string;
  shortUrl: string;
  url: string;
}

/**
 * HTTP layer for shortening and redirecting. Logic lives in ShortenerService.
 */
@Controller(ROUTE)
export class ShortenerController {
  private readonly baseUrl: string;

  constructor(
    private readonly shortener: ShortenerService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    // built from config, never from the Host header; drop a trailing slash to avoid `//`
    this.baseUrl = config.get('BASE_URL', { infer: true }).replace(/\/+$/, '');
  }

  /**
   * Shortens a Destination.
   *
   * @param body the validated request body
   * @returns `201` with the Key, Short URL and normalised Destination
   */
  @Post()
  async shorten(@Body() body: ShortenUrlDto): Promise<ShortenResponse> {
    const { key, url } = await this.shortener.shorten(body.url);
    return { key, shortUrl: `${this.baseUrl}/${ROUTE}/${key}`, url };
  }

  /**
   * Redirects a Short URL to its Destination with `302` and no caching,
   * so every Visit reaches the service (DESIGN.md §3.2).
   *
   * @param key the Key from the path
   * @param res the Express response, used to send the redirect
   */
  @Get(':key')
  async redirect(@Param('key') key: string, @Res() res: Response) {
    const destination = await this.shortener.getDestination(key);
    res.set('Cache-Control', 'no-store').redirect(302, destination);
  }
}

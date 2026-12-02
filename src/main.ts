import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import type { EnvironmentVariables } from './config/env.validation.js';
import { configureApp } from './configure-app.js';

/**
 * Boots the HTTP server on the configured port.
 */
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  configureApp(app);

  // close Redis cleanly on SIGTERM/SIGINT
  app.enableShutdownHooks();

  const config =
    app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();

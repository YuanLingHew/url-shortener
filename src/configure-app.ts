import { INestApplication, ValidationPipe } from '@nestjs/common';

/**
 * Applies the app-wide setup shared by `main.ts` and the e2e tests,
 * so tests run against the same pipes as production.
 *
 * @param app the Nest application, before `listen()` / `init()`
 * @returns the same app, for chaining
 */
export function configureApp<T extends INestApplication>(app: T): T {
  // reject unknown fields and convert payloads into DTO instances
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  return app;
}

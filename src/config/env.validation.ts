import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsUrl,
  Max,
  Min,
  validateSync,
} from 'class-validator';

/**
 * Environment variables the service reads, with the defaults from DESIGN.md §8.
 * Values come in as strings, so numbers and booleans are converted before validation.
 */
export class EnvironmentVariables {
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsUrl({ protocols: ['http', 'https'], require_tld: false })
  BASE_URL: string = 'http://localhost:3000';

  @IsUrl({ protocols: ['redis', 'rediss'], require_tld: false })
  REDIS_URL: string = 'redis://localhost:6379';

  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  URL_CHECK_TIMEOUT_MS: number = 5000;

  // only the exact strings "true"/"false" are accepted; anything else fails validation
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  ALLOW_PRIVATE_TARGETS: boolean = false;
}

/**
 * Validates and converts the raw environment for `ConfigModule.forRoot({ validate })`.
 * Missing variables fall back to their defaults; any invalid value throws, so the app fails at startup.
 *
 * @param config raw environment variables (strings), as loaded by `@nestjs/config`
 * @returns the validated variables with numbers and booleans already converted
 */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  // build the typed object; class field defaults cover missing variables
  const env = plainToInstance(EnvironmentVariables, config, {
    excludeExtraneousValues: false,
    exposeDefaultValues: true,
  });

  // collect every problem so one startup error lists them all
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length > 0) {
    const details = errors
      .map((e) => Object.values(e.constraints ?? {}).join(', '))
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  // return only the validated keys (see @nestjs/config `validate` docs)
  return {
    PORT: env.PORT,
    BASE_URL: env.BASE_URL,
    REDIS_URL: env.REDIS_URL,
    URL_CHECK_TIMEOUT_MS: env.URL_CHECK_TIMEOUT_MS,
    ALLOW_PRIVATE_TARGETS: env.ALLOW_PRIVATE_TARGETS,
  } as EnvironmentVariables;
}

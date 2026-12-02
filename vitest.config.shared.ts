import type { UserConfig } from 'vite';

/**
 * Settings shared by the unit and e2e Vitest configs.
 *
 * Vitest transpiles with Oxc, not tsc. Nest DI reads constructor parameter types from
 * decorator metadata, so legacy decorators with `emitDecoratorMetadata` must be on here
 * (otherwise injected params resolve as `undefined`).
 */
export const sharedConfig = {
  // Resolves the path aliases declared in tsconfig.json. Requires Vite 8.
  resolve: { tsconfigPaths: true },
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: true },
  },
} satisfies UserConfig;

import { defineConfig } from 'vitest/config';
import { sharedConfig } from './vitest.config.shared.js';

export default defineConfig({
  ...sharedConfig,
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    // pulling the Redis image on a cold machine can take a while
    hookTimeout: 120_000,
  },
});

import { defineConfig } from 'vitest/config';
import { sharedConfig } from './vitest.config.shared.js';

export default defineConfig({
  ...sharedConfig,
  test: {
    globals: true,
    root: './',
    include: ['src/**/*.spec.ts'],
  },
});

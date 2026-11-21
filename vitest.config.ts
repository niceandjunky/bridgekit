import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    env: {
      ZELLIS_WEBHOOK_SECRET: 'test-secret-for-ci',
    },
  },
});

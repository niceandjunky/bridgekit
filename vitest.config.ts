import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    env: {
      HR_WEBHOOK_SECRET: 'test-secret-for-ci',
      SHIPPING_DRIVER: 'mcp_rpc',
      SHIPPING_URL: 'http://localhost:9000',
    },
  },
});

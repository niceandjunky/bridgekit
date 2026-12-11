// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@niceandjunky/bridgekit-example': fileURLToPath(
        new URL('./apps/example/src/index.ts', import.meta.url),
      ),
      '@niceandjunky/bridgekit-engine': fileURLToPath(
        new URL('./packages/engine/src/index.ts', import.meta.url),
      ),
      '@niceandjunky/bridgekit-baseline': fileURLToPath(
        new URL('./packages/baseline/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    fileParallelism: false,
    include: [
      'apps/example/src/**/*.test.ts',
      'packages/create-bridgekit-project/src/**/*.test.ts',
      'packages/create-bridgekit-project/templates/example/src/**/*.test.ts',
      'src/**/*.test.ts',
      'scripts/**/*.test.ts',
      'packages/engine/src/**/*.test.ts',
      'packages/engine/test/**/*.test.ts',
      'packages/baseline/test/**/*.test.ts',
    ],
    env: {
      HR_WEBHOOK_SECRET: 'test-secret-for-ci',
    },
  },
});

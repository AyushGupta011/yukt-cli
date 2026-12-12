import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/security/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 120000,
  },
});

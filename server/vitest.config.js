import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/**/*.test.js'], fileParallelism: false, testTimeout: 60000, hookTimeout: 60000, globalSetup: './test/global-setup.js' },
});

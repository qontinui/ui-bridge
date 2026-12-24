import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    // Same ceilings as packages/ui-bridge, for the same reason: on a loaded CI
    // runner vitest's 5 s default fails a slow test on timing, not behavior. They only bound a genuinely hung test.
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});

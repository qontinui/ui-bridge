import { defineConfig } from 'vitest/config';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('./package.json') as { version: string };

export default defineConfig({
  // Mirror tsup's build-time `__SDK_VERSION__` injection (producer version).
  define: {
    __SDK_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    // Same ceilings as packages/ui-bridge, for the same reason: on a loaded CI
    // runner a test that searches a jsdom registry on both surfaces took 8 s
    // (main 7988ae44, job 157898229554) and vitest's 5 s default failed it on
    // timing, not behavior. They only bound a genuinely hung test.
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});

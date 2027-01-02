import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('./package.json') as { version: string };

export default defineConfig({
  // Mirror tsup's build-time `__SDK_VERSION__` injection so the health
  // handler resolves the same package.json version under test as in a
  // real bundle. See src/server/handlers.ts.
  define: {
    __SDK_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    globals: true,
    // Under CI, at most 3 workers, the count vitest picks on the hosted 4-core
    // VM. Its default is one per CPU but one, 127 on nawa, whatever memory the
    // job's `ram-*` class allows. Set here and not through VITEST_MAX_WORKERS,
    // which would also replace the lower limits in packages/ui-bridge and
    // ui-bridge-scene's smoke config.
    // Outside CI at most 8, because several sessions run tests on one machine at
    // once: 1.7 instead of 3.9 GiB on 128 CPUs, in 10 instead of 11 s. Under 16
    // CPUs vitest's default stands.
    maxWorkers: process.env.CI ? 3 : availableParallelism() >= 16 ? 8 : undefined,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Same ceilings as packages/ui-bridge, for the same reason: on a loaded CI
    // runner vitest's 5 s default fails a slow test on timing, not behavior. The
    // pairing tests that fill the 4096-entry nonce cache took up to 9.2 s there.
    // They only bound a genuinely hung test.
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});

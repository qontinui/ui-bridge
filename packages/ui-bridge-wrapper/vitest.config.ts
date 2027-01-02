import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'src/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    // Under CI, at most 3 workers, the count vitest picks on the hosted 4-core
    // VM. Its default is one per CPU but one, 127 on nawa, whatever memory the
    // job's `ram-*` class allows. Set here and not through VITEST_MAX_WORKERS,
    // which would also replace the lower limits in packages/ui-bridge and
    // ui-bridge-scene's smoke config.
    // Outside CI at most 8, because several sessions run tests on one machine at
    // once: 1.1 instead of 1.6 GiB on 128 CPUs, in the same 24 s. Under 16 CPUs
    // vitest's default stands.
    maxWorkers: process.env.CI ? 3 : availableParallelism() >= 16 ? 8 : undefined,
    // Builds cli-args, headless, ui-bridge and this package once, before any worker starts.
    globalSetup: ['./vitest.global-setup.ts'],
  },
});

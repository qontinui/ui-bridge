import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

// The package is ESM ("type": "module"), so the manifest is read, not required.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig({
  // Mirror tsup's build-time constant so src/density-cli.ts compiles under vitest.
  define: {
    __HEADLESS_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    // Every test in this package lives under src/ (the include vitest found
    // before this config existed).
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    // Under CI, at most 3 workers, the count vitest picks on the hosted 4-core
    // VM. Its default is one per CPU but one, 127 on nawa, whatever memory the
    // job's `ram-*` class allows. Set here and not through VITEST_MAX_WORKERS,
    // which would also replace the lower limits in packages/ui-bridge and
    // ui-bridge-scene's smoke config.
    // Outside CI at most 8, because several sessions run tests on one machine at
    // once: 1.0 instead of 1.4 GiB on 128 CPUs, in the same 4 s. Under 16 CPUs
    // vitest's default stands.
    maxWorkers: process.env.CI ? 3 : availableParallelism() >= 16 ? 8 : undefined,
    // Builds cli-args and this package once, before any worker starts.
    globalSetup: ['./vitest.global-setup.ts'],
  },
});

import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

/**
 * The injected-runtime test files that boot `src/injected/bootstrap` cold: each
 * case runs `vi.resetModules()` and re-imports the whole dispatcher graph. Run
 * among the bulk suite on a fully parallel CI runner, those imports starved and
 * timed out (finding ac099467). They run as their own project instead — after
 * the bulk suite (`sequence.groupOrder`) and on at most two workers — so each
 * cold import gets a quiet machine. A new file that boots the runtime cold
 * belongs on this list.
 */
const INJECTED_COLD_BOOT = [
  'src/control/text-visibility.transports.test.ts',
  'src/core/navigation-url.test.ts',
  'src/injected/bootstrap.capture.test.ts',
  'src/injected/bootstrap.page-registry.arming.test.tsx',
  'src/injected/content-dropped.bootstrap.arming.test.ts',
  'src/injected/control-batch.arming.test.ts',
  'src/injected/control-batch.parity.test.ts',
  'src/injected/element-action-history.parity.test.ts',
  'src/injected/element-state-aria-busy.arming.test.ts',
  'src/injected/execute-element-action-payload.arming.test.ts',
  'src/injected/execute-with-diff-timeline.arming.test.ts',
  'src/injected/get-element.arming.test.ts',
  'src/injected/metrics.arming.test.ts',
  'src/injected/injected-case-fence.bootstrap.test.ts',
  'src/injected/navigation-verbs.arming.test.tsx',
  'src/injected/read-verbs.arming.test.ts',
  'src/injected/read-verbs.parity.test.ts',
];

const TEST_FILES = ['src/**/*.test.ts', 'src/**/*.test.tsx'];
const NEVER_TESTED = ['node_modules', '.worktrees', 'dist'];
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('./package.json') as { version: string };

const cpus = availableParallelism();

export default defineConfig({
  // Mirror the tsup build-time constant so files that reference
  // `__SDK_VERSION__` (e.g. UIBridgeProviderInit) compile cleanly under
  // vitest. Source-of-truth is `package.json`'s `version` field.
  define: {
    __SDK_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    {
      // Outside CI half the CPUs and at most 16, because several sessions run this
      // suite on one machine at once. Under 16 CPUs vitest's default stands. One
      // run each of the whole suite on a busy 128-CPU machine, 2027-01-02:
      //    12 workers  194 s   4.0 GiB       32 workers  161 s   6.6 GiB
      //    16 workers  159 s   4.5 GiB      127 workers  192 s  17.3 GiB
      // Set here, on the root only: `test.maxWorkers` is inherited by the project
      // `unit`, which would then no longer follow a `--maxWorkers` of the caller.
      name: 'local-worker-limit',
      configureVitest({ vitest }) {
        if (!process.env.CI && cpus >= 16) {
          vitest.config.maxWorkers ??= Math.min(16, Math.floor(cpus / 2));
        }
      },
    },
  ],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    // The suite is ~600 files under jsdom, and many tests dynamically import
    // the provider/handler tree on first use. On a loaded CI runner that cold
    // import alone has taken 5-10 s, so vitest's 5 s test / 10 s hook defaults
    // failed main on timing, not behavior (e.g. 8 timeouts across 7 files on
    // bccd14d1 while the same commit was green on its merge candidate). At
    // 30 s the size tests (hundreds of registered elements or thousands of DOM
    // nodes, CPU-bound) were still too close: up to 24 s on a green run
    // (50961123635), and over it on 99ab39e4. This
    // ceiling only bounds a genuinely hung test; it measures no performance.
    testTimeout: 120_000,
    hookTimeout: 30_000,
    // Under CI, vitest's own default (one worker per CPU but one) up to 12, so
    // the hosted 4-core VM still runs 3. Uncapped it is 127 on nawa, whatever
    // memory the job's `ram-16g` class allows. 12 and not the 3 of the smaller
    // packages: at 3 this suite took 45 min on a loaded pool host and ran the
    // `build` job into its 75-minute limit. Set here and not through
    // VITEST_MAX_WORKERS, which would also replace the lower limits of
    // `injected-cold-boot` below and of ui-bridge-scene's smoke config.
    //
    // Outside CI the plugin `local-worker-limit` above sets the limit.
    maxWorkers: process.env.CI ? Math.min(12, Math.max(1, cpus - 1)) : undefined,
    // No root include/exclude: `extends: true` CONCATENATES array options, so
    // a root include would be added to each project's own and every project
    // would run every file. Each project names its files.
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: TEST_FILES,
          exclude: [...NEVER_TESTED, ...INJECTED_COLD_BOOT],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'injected-cold-boot',
          include: INJECTED_COLD_BOOT,
          exclude: NEVER_TESTED,
          // Both projects set `sequence` explicitly; only this one sets
          // `maxWorkers`. A CLI
          // `--sequence.*` replaces a project's whole `sequence` (both then sit
          // in group 0 with different maxWorkers, which vitest refuses), and a
          // CLI `--maxWorkers` does not lower this one, nor `unit` under CI,
          // which inherits the root value. `--no-file-parallelism` lowers both.
          sequence: { groupOrder: 1 },
          maxWorkers: 2,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/**/index.ts'],
    },
  },
});

/**
 * The mutants scripts/mutation-check.mjs runs. Each names the sites it swaps
 * (a file, its `MUTATION-SITE` name, and the original and mutant expressions
 * on that line), the suite it runs, and the tests it must fail: its required
 * file and the patterns a killing test's full name matches there
 * (scripts/mutation-verdict.mjs). Apart from the script, which runs on import,
 * so the unit suite can pin the patterns (src/mutation-verdict.test.ts).
 *
 * Each pattern names tests the mutant was measured to fail, on every leg the
 * smokes run.
 */

/** S-2 and S-3: every entity the snapshot calls visible drew in its region. */
const DREW_IN_ITS_REGION = / S-[23] [\w-]+: pose [AB], [\w-]+ drew in its region$/;
/** S-6's flicker case: a scene that never renders the same twice reads UNKNOWN. */
const FLICKER = / S-6 [\w-]+: a scene that never renders the same twice /;

export const MUTANTS = {
  'occluder-filter': {
    sites: [
      {
        file: 'src/geometry/visibility.ts',
        site: 'occluder-filter',
        original: 'otherHit !== undefined && otherHit.distance < ownHit.distance',
        mutant: 'false /* MUTANT: occluder-filter */',
      },
    ],
    suite: 'unit',
    requiredFile: 'src/geometry/visibility.test.tsx',
    // The visibility cases that read an occluder: plot-7 behind the wall, the
    // half-covered entity, the occluder named, and the visible list beside it.
    kills: [/occlud/],
  },
  'readback-ablation': {
    sites: [
      {
        file: 'src/readback/gpu.ts',
        site: 'readback-ablation',
        original: 'entity.visible = false;',
        mutant: 'entity.visible = wasVisible; /* MUTANT: readback-ablation */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: [
      DREW_IN_ITS_REGION,
      FLICKER,
      / S-7 [\w-]+: a DOM panel over plot-3 occludes it by name/,
    ],
  },
  'readback-loss': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-before',
        original: 'driver.unreadable()',
        mutant: 'null /* MUTANT: readback-loss */',
      },
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-after',
        original: 'await driver.settledLoss(afterFailure)',
        mutant: 'null /* MUTANT: readback-loss */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: [/ readback_unavailable [\w-]+: the GPU lost /],
  },
  'readback-stability': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-stability',
        original: 'withEntity === repeat',
        mutant: 'true /* MUTANT: readback-stability */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: [FLICKER],
  },
  'readback-read-order': {
    // Each read deferred to a microtask, so all three run after the block has
    // restored the renderer, and read the one target's LAST render.
    sites: [
      {
        file: 'src/readback/gpu.ts',
        site: 'readback-read-order',
        original: 'reads.push(driver.read(target, region));',
        mutant:
          'reads.push(Promise.resolve().then(() => driver.read(target, region))); /* MUTANT: readback-read-order */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: [DREW_IN_ITS_REGION],
  },
};

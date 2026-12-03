// @vitest-environment node
/**
 * Self-test of the redaction-surface ratchet's lint-coverage half
 * (`scripts/lib/lint-coverage.cjs`, used by `scripts/check-redaction-surface.cjs`).
 * Every guard the ratchet proves is a lint rule, so it is off for a file the
 * lint run never reaches: narrowing the root `lint` script or CI's lint job
 * must fail the check.
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 4
 * (follow-up a75007b9).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// A static relative import, so the real-browser placement check can follow it.
import lintCoverage from '../../../../scripts/lib/lint-coverage.cjs';

const { lintCoverageProblems } = lintCoverage as {
  lintCoverageProblems: (opts: {
    guardedFiles: string[];
    packageJson: string;
    workflow: { rel: string; text: string };
    job: string;
  }) => string[];
};

const ROOT = join(__dirname, '..', '..', '..', '..');
const GUARDED = [
  'packages/ui-bridge/src/core/dom-walk.ts',
  'packages/ui-bridge/src/density/reach.ts',
  'packages/ui-bridge/src/react/Provider.tsx',
];
const WORKFLOW = (run: string) =>
  `jobs:\n  lint-and-test:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: npm ci\n      - name: Lint\n        run: ${run}\n`;
const pkg = (lint: string) => JSON.stringify({ scripts: { lint } });
const run = (lint: string, ciRun = 'npm run lint') =>
  lintCoverageProblems({
    guardedFiles: GUARDED,
    packageJson: pkg(lint),
    workflow: { rel: '.github/workflows/ci.yml', text: WORKFLOW(ciRun) },
    job: 'lint-and-test',
  });

describe('the lint-coverage check of the redaction-surface ratchet', () => {
  it('passes the live root package.json and ci.yml lint-and-test job', () => {
    expect(
      lintCoverageProblems({
        guardedFiles: GUARDED,
        packageJson: readFileSync(join(ROOT, 'package.json'), 'utf8'),
        workflow: {
          rel: '.github/workflows/ci.yml',
          text: readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'),
        },
        job: 'lint-and-test',
      })
    ).toEqual([]);
  });

  it('passes a lint script whose patterns cover every guarded file', () => {
    expect(run('eslint "packages/*/src/**/*.{ts,tsx}" --max-warnings 0')).toEqual([]);
    expect(run('eslint packages --max-warnings 0')).toEqual([]);
    expect(run('eslint --max-warnings 0')).toEqual([]);
  });

  it('refuses a root lint script narrowed to a subtree of the guarded files', () => {
    const problems = run('eslint "packages/*/src/core/**/*.{ts,tsx}" --max-warnings 0').join('\n');
    expect(problems).toContain(
      'the root `lint` script (package.json) does not lint 2 guarded SDK file(s) (e.g. packages/ui-bridge/src/density/reach.ts, packages/ui-bridge/src/react/Provider.tsx)'
    );
    expect(problems).toContain(
      '.github/workflows/ci.yml job `lint-and-test` does not lint 2 guarded SDK file(s)'
    );
  });

  it('refuses a root lint script narrowed to .ts files, dropping the .tsx ones', () => {
    expect(run('eslint "packages/*/src/**/*.ts"').join('\n')).toContain(
      'does not lint 1 guarded SDK file(s) (e.g. packages/ui-bridge/src/react/Provider.tsx)'
    );
  });

  it('refuses a CI lint job that runs no eslint at the repo root', () => {
    expect(run('eslint packages', 'npm run build').join('\n')).toContain(
      '.github/workflows/ci.yml job `lint-and-test` runs no eslint at the repo root'
    );
    expect(run('eslint packages', 'npm -w packages/ui-bridge run lint').join('\n')).toContain(
      'runs no eslint at the repo root'
    );
  });

  it('refuses a CI lint job that calls eslint directly over a narrower glob', () => {
    expect(run('eslint packages', 'npx eslint "packages/*/src/core/**/*.ts"').join('\n')).toContain(
      '.github/workflows/ci.yml job `lint-and-test` does not lint 2 guarded SDK file(s)'
    );
  });

  it('counts patterns forwarded to the lint script after --', () => {
    expect(
      run(
        'eslint "packages/*/src/core/**/*.ts"',
        'npm run lint -- "packages/*/src/**/*.{ts,tsx}"'
      ).filter((p) => p.includes('ci.yml'))
    ).toEqual([]);
  });

  it('refuses a root package.json with no lint script, and a missing CI job', () => {
    expect(
      lintCoverageProblems({
        guardedFiles: GUARDED,
        packageJson: JSON.stringify({ scripts: {} }),
        workflow: { rel: '.github/workflows/ci.yml', text: 'jobs:\n  other:\n    steps: []\n' },
        job: 'lint-and-test',
      }).join('\n')
    ).toMatch(/no `lint` script[\s\S]*has no job `lint-and-test`/);
  });
});

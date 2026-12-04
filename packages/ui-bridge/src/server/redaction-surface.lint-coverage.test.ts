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

  // ---- an eslint run that cannot fail the job is not coverage ----------------
  const ciProblems = (workflowText: string, lint = 'eslint packages') =>
    lintCoverageProblems({
      guardedFiles: GUARDED,
      packageJson: pkg(lint),
      workflow: { rel: '.github/workflows/ci.yml', text: workflowText },
      job: 'lint-and-test',
    }).join('\n');
  const NO_RUN = 'runs no eslint at the repo root whose failure fails the job';

  it('does not credit a lint run whose failure is swallowed by ||, a pipe or a negation', () => {
    for (const ciRun of [
      'npm run lint || true',
      'npm run lint | tee lint.log',
      'npx eslint packages || exit 0',
      'npm run lint && echo ok || echo failed',
      '"! npx eslint packages"',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
    // With pipefail (named `shell: bash`, or `set -o pipefail`) a pipe fails the job.
    expect(
      ciProblems(
        'jobs:\n  lint-and-test:\n    steps:\n      - run: npm run lint | tee lint.log\n        shell: bash\n'
      )
    ).toBe('');
    expect(
      ciProblems(WORKFLOW('|\n          set -o pipefail\n          npm run lint | tee x'))
    ).toBe('');
  });

  it('does not credit a lint run after set +e in the step', () => {
    // With errexit off only the step's last status counts: a later command hides it.
    expect(
      ciProblems(WORKFLOW('|\n          set +e\n          npm run lint\n          echo done'))
    ).toContain(NO_RUN);
    expect(
      ciProblems(
        WORKFLOW('|\n          set +o errexit\n          npm run lint\n          echo done')
      )
    ).toContain(NO_RUN);
    // As the last command its status is the step's.
    expect(ciProblems(WORKFLOW('|\n          set +e\n          npm run lint'))).toBe('');
  });

  // ---- re-review of efdadde9: what counts as a command, and when it runs ----
  it('credits eslint and the package manager only as the command word, never in a comment', () => {
    for (const ciRun of [
      'echo npm run lint',
      'echo eslint packages',
      '"# npm run lint"',
      'printf %s npm run lint',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
    expect(ciProblems(WORKFLOW('|\n          npm ci # then npm run lint'))).toContain(NO_RUN);
    // A comment tail is dropped before the line is split, so a command word
    // inside it (after an operator) is not read either.
    expect(ciProblems(WORKFLOW('|\n          npm ci # && npm run lint'))).toContain(NO_RUN);
    // A `#` inside a word or quotes is not a comment.
    expect(ciProblems(WORKFLOW("|\n          npx eslint 'packages' --rule-x=a#b"))).toBe('');
    // The allowed prefixes still count.
    for (const ciRun of [
      'npx eslint packages',
      'npx -y eslint packages',
      'env CI=1 npm run lint',
      'CI=1 npm run lint',
      'exec npm run lint',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toBe('');
    }
  });

  it('credits a package script eslint run only in its final and-list, and never a backgrounded one', () => {
    const viaScript = (lint: string) =>
      lintCoverageProblems({
        guardedFiles: GUARDED,
        packageJson: pkg(lint),
        workflow: { rel: '.github/workflows/ci.yml', text: WORKFLOW('npm run lint') },
        job: 'lint-and-test',
      }).join('\n');
    expect(viaScript('eslint packages ; echo done')).toContain(
      'the root `lint` script ("eslint packages ; echo done") runs no eslint'
    );
    expect(viaScript('eslint packages &')).toContain('runs no eslint');
    expect(viaScript('eslint packages & wait')).toContain('runs no eslint');
    expect(viaScript('echo start ; eslint packages')).toBe('');
    expect(viaScript('tsc --noEmit && eslint packages')).toBe('');
  });

  it('does not credit a lint run a short-circuit, an exit or a compound body may skip', () => {
    for (const ciRun of [
      'true || npm run lint',
      'false && npm run lint',
      '|\n          exit 0\n          npm run lint',
      '"if false; then npm run lint; fi"',
      '|\n          lint() { npm run lint; }\n          lint',
      '|\n          case x in y) npm run lint ;; esac',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
  });

  it('treats a custom step shell as errexit off, crediting only its last command', () => {
    const shellStep = (shell: string, run: string) =>
      `jobs:\n  lint-and-test:\n    steps:\n      - shell: ${shell}\n        run: ${run}\n`;
    for (const shell of ['"bash {0}"', 'pwsh', 'cmd', 'python']) {
      expect(
        ciProblems(shellStep(shell, '|\n          npm run lint\n          echo ok')),
        shell
      ).toContain(NO_RUN);
      expect(ciProblems(shellStep(shell, 'npm run lint')), shell).toBe('');
    }
    // bash and sh are errexit-on: a later command does not hide the failure.
    for (const shell of ['bash', 'sh']) {
      expect(
        ciProblems(shellStep(shell, '|\n          npm run lint\n          echo ok')),
        shell
      ).toBe('');
    }
  });

  it('does not credit a step or job with continue-on-error or a non-trivial if', () => {
    const step = (extra: string) =>
      `jobs:\n  lint-and-test:\n    steps:\n      - run: npm run lint\n${extra}`;
    expect(ciProblems(step('        continue-on-error: true\n'))).toContain(NO_RUN);
    expect(ciProblems(step("        if: github.event_name == 'push'\n"))).toContain(NO_RUN);
    expect(ciProblems(step('        if: false\n'))).toContain(NO_RUN);
    expect(
      ciProblems(
        'jobs:\n  lint-and-test:\n    continue-on-error: true\n    steps:\n      - run: npm run lint\n'
      )
    ).toContain(NO_RUN);
    expect(
      ciProblems('jobs:\n  lint-and-test:\n    if: false\n    steps:\n      - run: npm run lint\n')
    ).toContain(NO_RUN);
    // Always-true forms still count, as the live job's `if: ${{ !cancelled() }}` does.
    expect(ciProblems(step('        if: ${{ !cancelled() }}\n'))).toBe('');
    expect(ciProblems(step('        continue-on-error: false\n'))).toBe('');
  });

  it('does not credit a lint run in another working directory, or after cd or pushd', () => {
    expect(
      ciProblems(
        'defaults:\n  run:\n    working-directory: packages/ui-bridge\njobs:\n  lint-and-test:\n    steps:\n      - run: npm run lint\n'
      )
    ).toContain(NO_RUN);
    expect(ciProblems(WORKFLOW('cd packages/ui-bridge && npm run lint'))).toContain(NO_RUN);
    expect(
      ciProblems(WORKFLOW('|\n          pushd packages/x\n          npx eslint src'))
    ).toContain(NO_RUN);
    expect(ciProblems(WORKFLOW('cd . && npm run lint'))).toBe('');
  });

  it('does not credit a workspaces run of the lint script as the root lint', () => {
    for (const ciRun of [
      'npm run lint -ws',
      'npm run lint --workspaces',
      'npm --workspaces=true run lint',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
  });

  it('lets patterns forwarded to a pattern-less lint script replace its default', () => {
    // `eslint --max-warnings 0` alone lints `.`; forwarded patterns replace it.
    expect(
      ciProblems(
        WORKFLOW('npm run lint -- "packages/*/src/core/**/*.ts"'),
        'eslint --max-warnings 0'
      )
    ).toContain('.github/workflows/ci.yml job `lint-and-test` does not lint 2 guarded SDK file(s)');
  });

  // ---- re-review of 6ebafa27 ----
  it('does not credit a lint run right of && in an and-list that is not the step last', () => {
    // bash -e ignores a failure of any command but the last in an and-list, and
    // the left side may skip the lint entirely; a later list then decides the step.
    for (const ciRun of [
      '|\n          npm run build && npm run lint\n          echo done',
      '|\n          [ "$X" = 1 ] && npm run lint\n          echo ok',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
    // The same and-list as the step's last list still decides the step.
    expect(ciProblems(WORKFLOW('npm run build && npm run lint'))).toBe('');
    // And a run that starts its list is still credited under errexit.
    expect(ciProblems(WORKFLOW('|\n          npm run lint\n          echo done'))).toBe('');
  });

  it('does not credit a lint command written into a here-document body', () => {
    for (const ciRun of [
      '|\n          cat > s.sh <<EOF\n          npm run lint\n          EOF\n          echo ok',
      "|\n          cat > s.sh <<'EOF'\n          npm run lint\n          EOF",
      '|\n          cat > s.sh <<-EOF\n          npm run lint\n          EOF',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
    // A lint after the body is read again.
    expect(
      ciProblems(
        WORKFLOW(
          '|\n          cat > s.sh <<EOF\n          x\n          EOF\n          npm run lint'
        )
      )
    ).toBe('');
  });

  it('credits only npm run, run-script and rr as a script run, skipping flags before the name', () => {
    for (const ciRun of ['npm lint', 'npm exec lint', 'pnpm -r lint', 'pnpm --recursive lint']) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
    for (const ciRun of [
      'npm run --silent lint',
      'npm run -s lint',
      'npm run-script lint',
      'npm rr lint',
      'npm --silent run lint',
      'pnpm lint',
      'yarn lint',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toBe('');
    }
  });

  // ---- re-review of 7567a76d ----
  it('credits npm test as the test script it runs, and npm lint as no script run', () => {
    const withScripts = (ciRun: string) =>
      lintCoverageProblems({
        guardedFiles: GUARDED,
        packageJson: JSON.stringify({
          scripts: { lint: 'eslint "packages/*/src/**/*.{ts,tsx}"', test: 'eslint packages' },
        }),
        workflow: { rel: '.github/workflows/ci.yml', text: WORKFLOW(ciRun) },
        job: 'lint-and-test',
      }).join('\n');
    // The lifecycle verb runs the `test` script, which lints every guarded file.
    expect(withScripts('npm test')).toBe('');
    expect(withScripts('npm t')).toBe('');
    // With both scripts present, `npm lint` still runs neither.
    expect(withScripts('npm lint')).toContain(NO_RUN);
  });

  it('continues a list across a newline after a trailing &&, || or |', () => {
    for (const ciRun of [
      '|\n          npm run build &&\n            npm run lint\n          echo done',
      '|\n          [ -n "$SKIP" ] ||\n            npm run lint',
      '|\n          npm run lint |\n            tee lint.log',
      '|\n          npm run build && # then lint\n            npm run lint\n          echo done',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
    // As the step's last list, the continued and-list still decides the step.
    expect(ciProblems(WORKFLOW('|\n          npm run build &&\n            npm run lint'))).toBe(
      ''
    );
  });

  it('does not credit a lint run in a function body written with a space before the parens', () => {
    for (const ciRun of [
      '|\n          lint () {\n            npm run lint\n          }\n          lint',
      '|\n          function lint {\n            npm run lint\n          }\n          lint',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
  });

  it('credits a lint run through time, and timeout or nice without options, naming any other wrapper', () => {
    for (const ciRun of [
      'time npm run lint',
      'time -p npm run lint',
      'timeout 600 npm run lint',
      'timeout 10m npx eslint packages',
      'nice npm run lint',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toBe('');
    }
    for (const [ciRun, wrapper] of [
      ['timeout -k 5 600 npm run lint', 'timeout'],
      ['nice -n 5 npm run lint', 'nice'],
      ['xargs npm run lint', 'xargs'],
      ['eval npm run lint', 'eval'],
    ]) {
      const problems = ciProblems(WORKFLOW(ciRun));
      expect(problems, ciRun).toContain(NO_RUN);
      expect(problems, ciRun).toContain(`an eslint run behind \`${wrapper}\` is not credited`);
    }
    // The root lint script's refusal names the wrapper too.
    expect(ciProblems(WORKFLOW('npm run lint'), 'xargs eslint packages')).toContain(
      'runs no eslint (an eslint run behind `xargs` is not credited'
    );
  });

  // ---- re-review of 304ae1b1 ----
  it('does not count an eslint invocation that lints nothing as a lint of the root', () => {
    const NARROW = 'npx eslint "packages/*/src/core/**/*.ts"';
    for (const info of [
      'npx eslint --version',
      'npx eslint -v',
      'npx eslint --help',
      'npx eslint --env-info',
      'npx eslint --init',
      'npx eslint --inspect-config',
      'npx eslint --print-config packages/ui-bridge/src/core/dom-walk.ts',
      'npx eslint --stdin < packages/ui-bridge/src/core/dom-walk.ts',
      'npm run lint -- --version',
    ]) {
      const workflow = `jobs:\n  lint-and-test:\n    steps:\n      - run: ${info}\n      - run: ${NARROW}\n`;
      expect(ciProblems(workflow), info).toContain(
        '.github/workflows/ci.yml job `lint-and-test` does not lint'
      );
    }
    // A root lint script that only prints the version lints nothing.
    expect(ciProblems(WORKFLOW('npm run lint'), 'eslint --version')).toContain(
      'the root `lint` script ("eslint --version") runs no eslint'
    );
  });

  it('credits a lint run whose failure an explicit || exit fails the job, and explains every other ||', () => {
    for (const ciRun of [
      '|\n          npm run lint || exit 1\n          echo done',
      '|\n          npm run lint || exit $?\n          echo done',
      '|\n          npm run lint || { echo "lint failed"; exit 2; }\n          echo done',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toBe('');
    }
    for (const ciRun of [
      '|\n          npm run lint || exit 0\n          echo done',
      '|\n          npm run lint || { echo "lint failed"; exit 0; }\n          echo done',
      '|\n          npm run lint || { echo "lint failed" && exit 1; }\n          echo done',
      '|\n          npm run lint || { exit 0; exit 1; }\n          echo done',
      '|\n          npm run lint | tee lint.log; exit ${PIPESTATUS[0]}',
    ]) {
      const problems = ciProblems(WORKFLOW(ciRun));
      expect(problems, ciRun).toContain(NO_RUN);
      expect(problems, ciRun).toContain(
        'an eslint run followed by `||` or piped onward is not credited'
      );
    }
  });

  it('reads a GitHub expression as one word, so a || inside it is no shell operator', () => {
    expect(ciProblems(WORKFLOW('npm run lint -- --max-warnings ${{ inputs.max || 0 }}'))).toBe('');
    expect(ciProblems(WORKFLOW('npx eslint packages --max-warnings ${{ inputs.max | 0 }}'))).toBe(
      ''
    );
    // `${{ github.workspace }}` is still the repo root for cd.
    expect(ciProblems(WORKFLOW('cd ${{ github.workspace }} && npm run lint'))).toBe('');
  });

  // ---- re-review of 46e4c576 ----
  it('credits a later lint run after a failing || exit, but not after an exit that may pass', () => {
    // A narrow first run, then the run that covers the guarded files: the
    // first run's failing exit must not hide the second.
    for (const ciRun of [
      '|\n          npx eslint packages/other || exit 1\n          npx eslint packages || exit 1',
      '|\n          npx eslint packages/other || { echo "other failed"; exit 1; }\n          npx eslint packages',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toBe('');
    }
    // An exit that can end the script with success still hides what follows.
    for (const ciRun of [
      '|\n          npx eslint packages/other || exit 0\n          npx eslint packages',
      '|\n          if [ -n "$SKIP" ]; then exit 0; fi\n          npx eslint packages',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
  });

  it('explains a piped or || run in the uncovered-files refusal too', () => {
    // The widening run is swallowed; the narrow one is credited, so the
    // refusal is "does not lint", and it must still say why the other was not counted.
    const problems = ciProblems(
      WORKFLOW(
        '|\n          npx eslint packages/ui-bridge/src/core\n          npx eslint packages || true'
      )
    );
    expect(problems).toContain('.github/workflows/ci.yml job `lint-and-test` does not lint');
    expect(problems).toContain('an eslint run followed by `||` or piped onward is not credited');
    // The same for the root lint script, and for a wrapper: the narrow run is
    // credited, the wrapped one is not, and the "does not lint" refusal says why.
    const root = ciProblems(
      WORKFLOW('npm run lint'),
      'eslint packages/ui-bridge/src/core && xargs eslint packages'
    );
    const rootLine = root
      .split('\n')
      .find((l) => l.startsWith('the root `lint` script (package.json) does not lint'));
    expect(rootLine).toContain('an eslint run behind `xargs` is not credited');
  });

  it('does not credit an || exit group that is piped onward or backgrounded', () => {
    for (const ciRun of [
      '|\n          npm run lint || { echo "lint failed"; exit 1; } | cat\n          echo done',
      '|\n          npm run lint || { echo "lint failed"; exit 1; } &\n          echo done',
    ]) {
      expect(ciProblems(WORKFLOW(ciRun)), ciRun).toContain(NO_RUN);
    }
  });

  it('applies forwarded arguments only to the lint script last command', () => {
    const viaScript = (lint: string, ciRun: string) =>
      lintCoverageProblems({
        guardedFiles: GUARDED,
        packageJson: pkg(lint),
        workflow: { rel: '.github/workflows/ci.yml', text: WORKFLOW(ciRun) },
        job: 'lint-and-test',
      }).join('\n');
    // `--version` lands on `echo ok`, so the eslint run before it still lints.
    expect(viaScript('eslint packages && echo ok', 'npm run lint -- --version')).toBe('');
    // ...and on the eslint run when it is the last command.
    expect(viaScript('echo start && eslint packages', 'npm run lint -- --version')).toContain(
      'runs no eslint'
    );
    // Forwarded patterns widen only the last command's run.
    expect(
      viaScript('eslint packages/ui-bridge/src/core && echo ok', 'npm run lint -- packages')
    ).toContain('does not lint 2 guarded SDK file(s)');
  });

  it('reads a pattern under the GitHub workspace as repo-relative', () => {
    expect(ciProblems(WORKFLOW('npx eslint "${{ github.workspace }}/packages"'))).toBe('');
    expect(ciProblems(WORKFLOW('npx eslint "$GITHUB_WORKSPACE/packages"'))).toBe('');
    expect(ciProblems(WORKFLOW('npx eslint "${{ github.workspace }}"'))).toBe('');
    expect(
      ciProblems(WORKFLOW('npx eslint "${{ github.workspace }}/packages/ui-bridge/src/core"'))
    ).toContain('does not lint 2 guarded SDK file(s)');
  });
});

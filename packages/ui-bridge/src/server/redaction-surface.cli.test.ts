// @vitest-environment node
/**
 * CLI-level test of the redaction-surface ratchet: `node
 * scripts/check-redaction-surface.cjs`, as CI runs it, must EXIT 1 on a
 * refused problem, not only report it. The library halves have their own
 * self-tests; this one pins the script's exit status end to end, over a copy
 * of the repo's tracked tree (with the real node_modules linked in), so the
 * real repo is never edited.
 *
 * Each case runs the whole ratchet (seconds locally, minutes on a loaded CI
 * runner), so only the end-to-end essentials live here: a clean pass, a
 * guard-reach refusal, a lint-coverage refusal, and the lint-coverage read
 * failing closed. What each refusal says
 * is pinned by the library tests (guard-reach, lint-coverage).
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 4
 * (follow-ups 697bfc0f, b771dc76, a75007b9).
 */
import { spawnSync, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..', '..');
const DENSITY_FILE = 'packages/ui-bridge/src/density/affordances.ts';
let fixture = '';

function runCheck(): { status: number | null; stderr: string; stdout: string } {
  const r = spawnSync(process.execPath, ['scripts/check-redaction-surface.cjs'], {
    cwd: fixture,
    encoding: 'utf8',
  });
  return { status: r.status, stderr: r.stderr, stdout: r.stdout };
}
/** Run the check with `rel` rewritten by `edit`, restoring it afterwards. */
function runWith(rel: string, edit: (text: string) => string) {
  const file = join(fixture, rel);
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, edit(before));
  try {
    return runCheck();
  } finally {
    writeFileSync(file, before);
  }
}

beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), 'redaction-cli-'));
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  for (const rel of files) {
    const to = join(fixture, rel);
    mkdirSync(dirname(to), { recursive: true });
    try {
      copyFileSync(join(ROOT, rel), to);
    } catch {
      // A tracked file deleted in the working tree: absent in the copy too.
    }
  }
  symlinkSync(join(ROOT, 'node_modules'), join(fixture, 'node_modules'), 'junction');
  execFileSync('git', ['init', '-q'], { cwd: fixture });
  execFileSync('git', ['add', '-A'], { cwd: fixture });
}, 300_000);

afterAll(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
});

describe('node scripts/check-redaction-surface.cjs', () => {
  it('exits 0 on an unmodified copy of the tracked tree', () => {
    const r = runCheck();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('redaction:check-surface OK');
  }, 300_000);

  it('exits 1 when a density core file switches no-restricted-globals off inline', () => {
    const r = runWith(DENSITY_FILE, (t) => `/* eslint no-restricted-globals: off */\n${t}`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      'ERROR: something outside eslint.config.js switches the §4.6 Layer-1 guard off'
    );
    expect(r.stderr).toContain(
      `${DENSITY_FILE}: an inline \`/* eslint no-restricted-globals: ... */\` comment switches the rule off`
    );
  }, 300_000);

  it('exits 1 when the root lint script is narrowed away from the guarded files', () => {
    // The only end-to-end run of the lint-coverage half and its exit.
    const r = runWith('package.json', (t) => {
      const pkg = JSON.parse(t) as { scripts: Record<string, string> };
      pkg.scripts.lint = 'eslint "packages/*/src/core/**/*.{ts,tsx}" --max-warnings 0';
      return JSON.stringify(pkg, null, 2);
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ERROR: the lint run does not cover every guarded SDK file');
    expect(r.stderr).toContain('the root `lint` script (package.json) does not lint');
  }, 300_000);

  it('exits 1 naming the CI workflow read, not the route table, when ci.yml cannot be read', () => {
    // Untracked as well as moved, so the earlier tracked-file scans (which read
    // every tracked workflow) do not fail first: only the lint-coverage read does.
    const rel = '.github/workflows/ci.yml';
    const file = join(fixture, rel);
    execFileSync('git', ['rm', '-q', '--cached', rel], { cwd: fixture });
    renameSync(file, `${file}.moved`);
    let r;
    try {
      r = runCheck();
    } finally {
      renameSync(`${file}.moved`, file);
      execFileSync('git', ['add', rel], { cwd: fixture });
    }
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      'ERROR: could not read the lint run from package.json or .github/workflows/ci.yml'
    );
    expect(r.stderr).not.toContain('If the route table style changed');
  }, 300_000);
});

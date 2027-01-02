#!/usr/bin/env node
/**
 * Tests for scripts/publish-derive-tag.sh against a throwaway git repository
 * and a stand-in for `npm`: no network, no registry. The script decides what a
 * tag publishes, and runs only when a release tag is pushed, so nothing else
 * would notice a change that makes it refuse a good tag or accept a bad one.
 *
 * Usage:  node scripts/publish-derive-tag.test.mjs
 * Exit:   0 all passed / 1 one or more failed
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'publish-derive-tag.sh');
const TMP = mkdtempSync(path.join(tmpdir(), 'derive-tag-'));
const REPO = path.join(TMP, 'repo');
const BIN = path.join(TMP, 'bin');
const ANSWER = path.join(TMP, 'npm-answer');
// Also on a setup failure, which ends the run before the last line.
process.on('exit', () => rmSync(TMP, { recursive: true, force: true }));

// A GIT_DIR or similar inherited from a hook would aim git at the real repository.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
);
const git = (...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd: REPO, env: cleanEnv, encoding: 'utf8' }
  ).trim();

function writePackage(dir, manifest) {
  mkdirSync(path.join(REPO, 'packages', dir), { recursive: true });
  writeFileSync(path.join(REPO, 'packages', dir, 'package.json'), JSON.stringify(manifest));
}

mkdirSync(REPO, { recursive: true });
mkdirSync(BIN, { recursive: true });
git('init', '-q');
writePackage('leaf', { name: '@t/leaf', version: '1.2.3' });
writePackage('hidden', { name: '@t/hidden', version: '1.0.0', private: true });
git('add', '-A');
git('commit', '-q', '-m', 'landed');
const landed = git('rev-parse', 'HEAD');
// The default branch has moved on since the tagged commit.
git('commit', '-q', '--allow-empty', '-m', 'landed later');
git('update-ref', 'refs/remotes/origin/main', 'HEAD');
git('commit', '-q', '--allow-empty', '-m', 'unlanded');
const unlanded = git('rev-parse', 'HEAD');

// Answers only the one question the script may ask, and like npm prints an
// error on stderr.
writeFileSync(
  path.join(BIN, 'npm'),
  `#!/bin/sh
if [ "$*" != "view @t/leaf name" ]; then echo "unexpected: npm $*" >&2; exit 64; fi
if [ "$NPM_STATUS" -eq 0 ]; then cat "$NPM_ANSWER"; else cat "$NPM_ANSWER" >&2; fi
exit "$NPM_STATUS"
`
);
chmodSync(path.join(BIN, 'npm'), 0o755);

let runs = 0;
/** Runs the script for `tag`; `npm view` prints `answer` and exits `status`. */
function derive(tag, { answer = '', status = 1, sha = landed, branch = 'main' } = {}) {
  runs += 1;
  const output = path.join(TMP, `output-${runs}`);
  writeFileSync(output, 'earlier=kept\n');
  writeFileSync(ANSWER, answer);
  const run = spawnSync('bash', [SCRIPT], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...cleanEnv,
      PATH: `${BIN}${path.delimiter}${cleanEnv.PATH}`,
      NPM_ANSWER: ANSWER,
      NPM_STATUS: String(status),
      TAG: tag,
      DEFAULT_BRANCH: branch,
      GITHUB_SHA: sha,
      GITHUB_OUTPUT: output,
    },
  });
  return { exit: run.status, log: `${run.stdout}${run.stderr}`, out: readFileSync(output, 'utf8') };
}

let failed = 0;
let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(
      `  FAIL ${name}\n       ${error.message.split('\n').slice(0, 6).join('\n       ')}`
    );
  }
}

const accepted = (result, version, first) => {
  assert.equal(result.exit, 0, result.log.slice(0, 500));
  assert.equal(
    result.out,
    `earlier=kept\nname=leaf\npackage=@t/leaf\nversion=${version}\nfirst_publish=${first}\n`
  );
};
const refused = (result, why) => {
  assert.equal(result.exit, 1, result.log.slice(0, 500));
  assert.match(result.log, why);
  assert.equal(result.out, 'earlier=kept\n', 'a refused tag still wrote outputs');
};

const BOOTSTRAP = 'leaf-v0.0.0-bootstrap.1';
const E404 = 'npm error code E404\n';

test('a release tag at the manifest version is accepted', () =>
  accepted(derive('leaf-v1.2.3'), '1.2.3', false));
test('a bootstrap tag is accepted when npm answers E404', () =>
  accepted(derive(BOOTSTRAP, { answer: E404 }), '0.0.0-bootstrap.1', true));
// More than a pipe buffer after the match: a `printf | grep -q` under pipefail
// loses this E404 and refuses the publish.
test('a long answer does not hide its E404', () =>
  accepted(
    derive(BOOTSTRAP, { answer: E404 + 'npm error detail\n'.repeat(20000) }),
    '0.0.0-bootstrap.1',
    true
  ));
test('a failed probe without E404 is refused', () =>
  refused(derive(BOOTSTRAP, { answer: 'npm error code ETIMEDOUT\n' }), /no E404/));
test('a bootstrap tag for a name npm holds is refused', () =>
  refused(derive(BOOTSTRAP, { answer: '@t/leaf\n', status: 0 }), /already exists on npm/));
// Each would reach the first-publish arm if the bootstrap pattern were looser.
for (const suffix of ['0.0.0-bootstrap.01', '0.0.0-bootstrap.1x', '10.0.0-bootstrap.1']) {
  test(`${suffix} is not a bootstrap version`, () =>
    refused(derive(`leaf-v${suffix}`, { answer: E404 }), /is 1\.2\.3/));
}
test('a version the manifest does not hold is refused', () =>
  refused(derive('leaf-v1.2.4'), /is 1\.2\.3/));
test('a tag with no version is refused', () => refused(derive('leaf'), /Could not derive/));
test('a tag naming no package is refused', () =>
  refused(derive('absent-v1.0.0'), /No package\.json/));
test('a private package is refused', () => refused(derive('hidden-v1.0.0'), /private: true/));
test('a commit not on the default branch is refused', () =>
  refused(derive('leaf-v1.2.3', { sha: unlanded }), /which is not on main/));
test('a missing default branch ref is refused', () =>
  refused(derive('leaf-v1.2.3', { branch: 'absent' }), /No remote-tracking ref/));
test('a commit git cannot read is refused as undecided', () =>
  refused(derive('leaf-v1.2.3', { sha: '0'.repeat(40) }), /Could not decide whether/));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

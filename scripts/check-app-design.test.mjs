#!/usr/bin/env node
/**
 * Table tests for scripts/check-app-design.mjs, with a stubbed command runner:
 * no git, no network and no kit. Its quiet failures are the ones pinned here: a
 * pull request checked without its base lets a new picture of unknown origin
 * in, and a lost exit status turns a red check green.
 *
 * Usage:  node scripts/check-app-design.test.mjs
 * Exit:   0 all passed / 1 one or more failed
 */
import assert from 'node:assert/strict';
import { checkApp, pickBase } from './check-app-design.mjs';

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

const PR = {
  GITHUB_EVENT_NAME: 'pull_request',
  GITHUB_BASE_REF: 'release',
  GITHUB_REF: 'refs/pull/1/merge',
};
const push = (branch) => ({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: `refs/heads/${branch}` });

for (const [name, env, expected] of [
  ['a pull request uses its own base branch', PR, 'release'],
  ['a merge candidate uses main', push('merge-candidate/42'), 'main'],
  ['a push to main has no base', push('main'), null],
  [
    'a manual run has no base',
    { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main' },
    null,
  ],
  ['a run outside Actions has no base', {}, null],
]) {
  test(name, () => assert.equal(pickBase(env), expected));
}

/** Runs the check with statuses by command word, and records every call. */
function runWith(env, statuses) {
  const calls = [];
  const exit = checkApp('docs-site', env, (command, args) => {
    const word = command === 'git' ? 'git' : args[1];
    calls.push(command === 'git' ? args : args.slice(1));
    return statuses[word] ?? 0;
  });
  return { exit, calls };
}

test('a pull request fetches its base, then passes it to the media check only', () => {
  const { exit, calls } = runWith(PR, {});
  assert.equal(exit, 0);
  assert.deepEqual(calls, [
    [
      'fetch',
      '--no-tags',
      '--depth=1',
      'origin',
      '+refs/heads/release:refs/remotes/origin/release',
    ],
    ['compile', '--check', '--out', 'src/design', '--root', 'docs-site'],
    ['assets', 'check', '--base', 'origin/release', '--root', 'docs-site'],
  ]);
});
test('without a base nothing is fetched and no --base is passed', () => {
  const { exit, calls } = runWith(push('main'), {});
  assert.equal(exit, 0);
  assert.deepEqual(
    calls.map((args) => args.includes('--base') || args[0] === 'fetch'),
    [false, false]
  );
});
test('a base that cannot be fetched is exit 3, not a pass', () =>
  assert.equal(runWith(PR, { git: 128 }).exit, 3));
test('a pull request without a base branch is exit 3, not a pass', () =>
  assert.equal(runWith({ GITHUB_EVENT_NAME: 'pull_request' }, {}).exit, 3));
test('a stale compile fails although the media is right', () =>
  assert.equal(runWith({}, { compile: 1 }).exit, 1));
test('undeclared media fails although the compile is right, and both ran', () => {
  const { exit, calls } = runWith({}, { assets: 1 });
  assert.equal(exit, 1);
  assert.equal(calls.length, 2);
});
test('the highest status wins', () => assert.equal(runWith({}, { compile: 1, assets: 3 }).exit, 3));

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;

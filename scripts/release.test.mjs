#!/usr/bin/env node
/**
 * Self-test of the release applier (scripts/release.mjs).
 *
 * The applier decides every published version, so a defect in it ships a
 * wrong number to npm with nothing downstream to catch it. Each case below is
 * one of the Phase 2 cases in the plan's "Tests that can fail" list, run
 * against fixture workspaces and fixture git repositories (a bare repository
 * stands in for `origin`, and a stub command for `npm view` / PyPI) in a temp
 * directory: no network, and nothing in this checkout is touched.
 *
 * Every case has a mutation (listed in the plan) that turns it red; most
 * are mutations of release.mjs, and 5b's restores the literal in
 * ui_bridge/__init__.py. The run asserts it executed exactly the listed cases, so a case that
 * silently stops running fails the run rather than shrinking it.
 *
 * Usage:  node scripts/release.test.mjs
 * Exit:   0 all passed / 1 one or more failed (or a case missing)
 *
 * Plan: 2026-12-08-ui-bridge-feature-prs-hand-bump-the-package-version-so-concurrent-prs-conflict, Phase 2.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SCRIPT = path.join(HERE, 'release.mjs');
const TMP = mkdtempSync(path.join(tmpdir(), 'release-test-'));
const HEADER =
  '<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->';

/** The plan's Phase 2 case list. A case missing from the run fails it. */
const CASES = ['1', '2', '3', '4', '5', '5b', '6', '7', '8', '9', '10'];

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'release-test',
  GIT_AUTHOR_EMAIL: 'release-test@example.invalid',
  GIT_COMMITTER_NAME: 'release-test',
  GIT_COMMITTER_EMAIL: 'release-test@example.invalid',
};

let passed = 0;
let failed = 0;
const ran = [];
function test(id, name, fn) {
  ran.push(id);
  try {
    fn();
    passed += 1;
    console.log(`  ok   case ${id}: ${name}`);
  } catch (e) {
    failed += 1;
    console.error(
      `  FAIL case ${id}: ${name}\n       ${String(e.message).split('\n').slice(0, 8).join('\n       ')}`
    );
  }
}

// ---------------------------------------------------------------- fixtures

function sh(cwd, cmd, args, { allowFail = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: ENV, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.join(' ')} (in ${cwd}) exited ${r.status}: ${r.stderr}`);
  }
  return r;
}
const gitOut = (cwd, ...args) => sh(cwd, 'git', args).stdout.trim();

/** Run release.mjs in `cwd`. */
function release(cwd, args, env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    env: { ...ENV, ...env },
    encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, json) => writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);

/** The repo's real package graph, reduced to the internal edges. */
function basePackages() {
  return {
    'packages/ui-bridge-cli-args': { name: '@qontinui/ui-bridge-cli-args', version: '0.3.0' },
    'packages/ui-bridge-headless': {
      name: '@qontinui/ui-bridge-headless',
      version: '0.9.0',
      devDependencies: { '@qontinui/ui-bridge-cli-args': '>=0.3.0 <1' },
    },
    'packages/ui-bridge': {
      name: '@qontinui/ui-bridge',
      version: '0.84.0',
      peerDependencies: { '@qontinui/ui-bridge-headless': '>=0.1.0 <1' },
    },
    'packages/ui-bridge-server': {
      name: '@qontinui/ui-bridge-server',
      version: '0.10.0',
      dependencies: { '@qontinui/ui-bridge': '>=0.81.0 <1' },
    },
    'packages/ui-bridge-native': {
      name: '@qontinui/ui-bridge-native',
      version: '0.17.0',
      peerDependencies: { '@qontinui/ui-bridge': '>=0.59.0 <1' },
    },
    'packages/ui-bridge-scene': {
      name: '@qontinui/ui-bridge-scene',
      version: '0.1.0',
      private: true,
      peerDependencies: { '@qontinui/ui-bridge': '>=0.82.0 <1' },
    },
    'packages/create-ui-bridge-wrapper': { name: 'create-ui-bridge-wrapper', version: '0.1.0' },
  };
}

/**
 * A fixture repository: the workspaces, the Python package (its real
 * `ui_bridge/__init__.py`), the real `.changeset/README.md`, and optionally an
 * npm-written lockfile. Committed on `main`.
 */
function makeRepo(name, { packages = basePackages(), lock = false, gitConfig = {} } = {}) {
  const root = path.join(TMP, name);
  mkdirSync(root, { recursive: true });
  writeJson(path.join(root, 'package.json'), {
    name: 'fixture-root',
    private: true,
    workspaces: ['packages/*'],
  });
  for (const [dir, json] of Object.entries(packages)) {
    mkdirSync(path.join(root, dir), { recursive: true });
    writeJson(path.join(root, dir, 'package.json'), json);
  }
  const py = path.join(root, 'packages/ui-bridge-python');
  mkdirSync(path.join(py, 'ui_bridge'), { recursive: true });
  writeFileSync(
    path.join(py, 'pyproject.toml'),
    '[build-system]\nrequires = ["hatchling"]\n\n[project]\nname = "ui-bridge-python"\nversion = "0.5.0"\n\n[tool.black]\nline-length = 100\n'
  );
  cpSync(
    path.join(REPO, 'packages/ui-bridge-python/ui_bridge/__init__.py'),
    path.join(py, 'ui_bridge/__init__.py')
  );
  mkdirSync(path.join(root, '.changeset'));
  cpSync(path.join(REPO, '.changeset/README.md'), path.join(root, '.changeset/README.md'));
  if (lock)
    sh(root, 'npm', [
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--offline',
      '--no-audit',
      '--no-fund',
    ]);
  sh(root, 'git', ['init', '-q', '-b', 'main']);
  for (const [k, v] of Object.entries(gitConfig)) sh(root, 'git', ['config', k, v]);
  commitAll(root, 'initial');
  return root;
}

function commitAll(root, message) {
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-q', '-m', message]);
  return gitOut(root, 'rev-parse', 'HEAD');
}

/** Write (and by default commit) a fragment. */
function fragment(root, file, lines, body = `Change ${file}.`, { commit = true } = {}) {
  writeFileSync(
    path.join(root, '.changeset', file),
    `---\n${lines.join('\n')}${lines.length ? '\n' : ''}---\n\n${body}\n`
  );
  return commit ? commitAll(root, `feat: ${file}`) : null;
}

function planJson(root) {
  const r = release(root, ['plan', '--json']);
  assert.equal(r.status, 0, `plan --json exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const versionOf = (plan, name) => plan.releases.find((r) => r.name === name)?.to;
const pkg = (root, dir) => readJson(path.join(root, dir, 'package.json'));

function apply(root) {
  const r = release(root, ['apply']);
  assert.equal(r.status, 0, `apply exited ${r.status}: ${r.stderr}${r.stdout}`);
  return r;
}

// ---------------------------------------------------------------- cases

test('1', 'two fragments at patch and minor: the highest level wins', () => {
  const root = makeRepo('case1');
  fragment(root, 'a-patch.md', ['"@qontinui/ui-bridge": patch']);
  fragment(root, 'b-minor.md', ['"@qontinui/ui-bridge": minor']);
  assert.equal(versionOf(planJson(root), '@qontinui/ui-bridge'), '0.85.0');
});

test('2', 'a minor on 0.84.3 gives 0.85.0, resetting the patch', () => {
  const packages = basePackages();
  packages['packages/ui-bridge'].version = '0.84.3';
  const root = makeRepo('case2', { packages });
  fragment(root, 'minor.md', ['"@qontinui/ui-bridge": minor']);
  assert.equal(versionOf(planJson(root), '@qontinui/ui-bridge'), '0.85.0');
});

test(
  '3',
  'co-release floor: server rises to >=0.85.0 <1; unreleased native keeps its peer floor',
  () => {
    const root = makeRepo('case3');
    fragment(root, 'feat.md', [
      '"@qontinui/ui-bridge": minor',
      '"@qontinui/ui-bridge-server": patch',
    ]);
    apply(root);
    assert.equal(pkg(root, 'packages/ui-bridge').version, '0.85.0');
    assert.equal(pkg(root, 'packages/ui-bridge-server').version, '0.10.1');
    assert.equal(
      pkg(root, 'packages/ui-bridge-server').dependencies['@qontinui/ui-bridge'],
      '>=0.85.0 <1'
    );
    assert.equal(
      pkg(root, 'packages/ui-bridge-native').peerDependencies['@qontinui/ui-bridge'],
      '>=0.59.0 <1'
    );
    assert.equal(pkg(root, 'packages/ui-bridge-native').version, '0.17.0');
    assert.equal(
      pkg(root, 'packages/ui-bridge-scene').peerDependencies['@qontinui/ui-bridge'],
      '>=0.82.0 <1'
    );

    // F2 on a peer edge: wrapper peers on ui-bridge, so raising that floor
    // narrows a published peer range, and wrapper's patch lifts to its
    // breaking level (minor on 0.x).
    const packages = basePackages();
    packages['packages/ui-bridge-wrapper'] = {
      name: '@qontinui/ui-bridge-wrapper',
      version: '0.17.1',
      peerDependencies: { '@qontinui/ui-bridge': '>=0.47.0 <1' },
    };
    const peer = makeRepo('case3-peer', { packages });
    fragment(peer, 'feat.md', [
      '"@qontinui/ui-bridge": minor',
      '"@qontinui/ui-bridge-wrapper": patch',
    ]);
    apply(peer);
    const wrapper = pkg(peer, 'packages/ui-bridge-wrapper');
    assert.equal(wrapper.version, '0.18.0', 'the F2 peer lift did not raise wrapper to minor');
    assert.equal(wrapper.peerDependencies['@qontinui/ui-bridge'], '>=0.85.0 <1');
  }
);

test(
  '4',
  'a major on 0.x: out-of-range dependents join (patch via dependencies, breaking via peers), private ranges follow',
  () => {
    const root = makeRepo('case4');
    fragment(root, 'breaking.md', ['"@qontinui/ui-bridge": major']);
    apply(root);
    assert.equal(pkg(root, 'packages/ui-bridge').version, '1.0.0');
    const server = pkg(root, 'packages/ui-bridge-server');
    assert.equal(server.version, '0.10.1');
    assert.equal(server.dependencies['@qontinui/ui-bridge'], '>=1.0.0 <2');
    const native = pkg(root, 'packages/ui-bridge-native');
    assert.equal(native.version, '0.18.0');
    assert.equal(native.peerDependencies['@qontinui/ui-bridge'], '>=1.0.0 <2');
    const scene = pkg(root, 'packages/ui-bridge-scene');
    assert.equal(scene.peerDependencies['@qontinui/ui-bridge'], '>=1.0.0 <2');
    assert.equal(scene.version, '0.1.0');
    assert.equal(existsSync(path.join(root, 'packages/ui-bridge-scene/CHANGELOG.md')), false);
  }
);

test(
  '5',
  'a fragment naming a private or unknown package, or a bad level, exits 2 naming file and line',
  () => {
    const root = makeRepo('case5');
    fragment(root, 'private.md', ['"@qontinui/ui-bridge-scene": minor']);
    let r = release(root, ['plan']);
    assert.equal(r.status, 2, `private: exit ${r.status}`);
    assert.match(r.stderr, /\.changeset\/private\.md:2: .*private/);
    rmSync(path.join(root, '.changeset/private.md'));
    fragment(root, 'unknown.md', ['"@qontinui/no-such-package": minor'], 'x', { commit: false });
    r = release(root, ['plan']);
    assert.equal(r.status, 2, `unknown: exit ${r.status}`);
    assert.match(r.stderr, /\.changeset\/unknown\.md:2: unknown package/);
    rmSync(path.join(root, '.changeset/unknown.md'));
    fragment(root, 'level.md', ['"@qontinui/ui-bridge": huge'], 'x', { commit: false });
    r = release(root, ['apply']);
    assert.equal(r.status, 2, `bad level: exit ${r.status}`);
    assert.match(r.stderr, /\.changeset\/level\.md:2: level "huge"/);

    // A named package whose own version is not semver-valid exits 2 too.
    const packages = basePackages();
    packages['packages/ui-bridge-native'].version = 'next';
    const badVersion = makeRepo('case5-version', { packages });
    fragment(badVersion, 'native.md', ['"@qontinui/ui-bridge-native": patch']);
    r = release(badVersion, ['plan']);
    assert.equal(r.status, 2, `invalid version: exit ${r.status}`);
    assert.match(r.stderr, /\.changeset\/native\.md:2: .*not a valid semver version/);
  }
);

test(
  '5b',
  'a ui-bridge-python release writes pyproject.toml and leaves no __version__ literal',
  () => {
    const root = makeRepo('case5b');
    fragment(root, 'py.md', ['"ui-bridge-python": patch']);
    apply(root);
    const pyproject = readFileSync(
      path.join(root, 'packages/ui-bridge-python/pyproject.toml'),
      'utf8'
    );
    assert.match(pyproject, /^\[project\]\nname = "ui-bridge-python"\nversion = "0\.5\.1"$/m);
    const init = readFileSync(
      path.join(root, 'packages/ui-bridge-python/ui_bridge/__init__.py'),
      'utf8'
    );
    assert.doesNotMatch(
      init,
      /__version__\s*=\s*["']/,
      'ui_bridge/__init__.py carries a version literal'
    );
    assert.match(init, /^__version__ = importlib\.metadata\.version\("ui-bridge-python"\)$/m);
    assert.match(
      readFileSync(path.join(root, 'packages/ui-bridge-python/CHANGELOG.md'), 'utf8'),
      /^## 0\.5\.1$/m
    );
  }
);

test(
  '6',
  'the lockfile changes only in the released packages entries, and equals npm own output',
  () => {
    const root = makeRepo('case6', { lock: true });
    const before = readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    fragment(root, 'feat.md', [
      '"@qontinui/ui-bridge": minor',
      '"@qontinui/ui-bridge-server": patch',
    ]);
    apply(root);
    const after = readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    const a = JSON.parse(before);
    const b = JSON.parse(after);
    const released = new Set(['packages/ui-bridge', 'packages/ui-bridge-server']);
    assert.deepEqual(Object.keys(b.packages), Object.keys(a.packages));
    for (const key of Object.keys(a.packages)) {
      if (!released.has(key))
        assert.deepEqual(b.packages[key], a.packages[key], `lock.packages["${key}"] changed`);
    }
    assert.deepEqual(
      { ...b, packages: null },
      { ...a, packages: null },
      'a top-level lockfile field changed'
    );
    assert.equal(b.packages['packages/ui-bridge'].version, '0.85.0');
    assert.equal(
      b.packages['packages/ui-bridge-server'].dependencies['@qontinui/ui-bridge'],
      '>=0.85.0 <1'
    );

    // npm's own output for the same manifests, from the pre-apply lockfile.
    // The fixture has only workspace dependencies, so npm resolves it offline.
    const npmDir = path.join(TMP, 'case6-npm');
    cpSync(root, npmDir, { recursive: true, filter: (src) => !src.includes(`${path.sep}.git`) });
    writeFileSync(path.join(npmDir, 'package-lock.json'), before);
    sh(npmDir, 'npm', [
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--offline',
      '--no-audit',
      '--no-fund',
    ]);
    assert.equal(
      after,
      readFileSync(path.join(npmDir, 'package-lock.json'), 'utf8'),
      'applied lockfile differs from npm output'
    );

    // A lockfile entry missing a block the manifest has is refused (exit 2),
    // and the refusal writes nothing: apply is all-or-nothing.
    const broken = makeRepo('case6-broken', { lock: true });
    const lockPath = path.join(broken, 'package-lock.json');
    const lock = readJson(lockPath);
    delete lock.packages['packages/ui-bridge-server'].dependencies;
    writeJson(lockPath, lock);
    commitAll(broken, 'chore: a lockfile missing a block');
    fragment(broken, 'feat.md', [
      '"@qontinui/ui-bridge": minor',
      '"@qontinui/ui-bridge-server": patch',
    ]);
    const r = release(broken, ['apply']);
    assert.equal(r.status, 2, `missing lock block: exit ${r.status}`);
    assert.match(r.stderr, /packages\["packages\/ui-bridge-server"\]\.dependencies/);
    assert.equal(sh(broken, 'git', ['status', '--porcelain']).stdout, '', 'a refused apply wrote');
  }
);

test(
  '7',
  'CHANGELOG.md: header, newest section first, fragment text + 12-char add sha sorted by filename; shallow exits 2',
  () => {
    const root = makeRepo('case7', { gitConfig: { 'core.abbrev': '7' } });
    const shaB = fragment(root, 'b-second.md', ['"@qontinui/ui-bridge": minor'], 'Second entry.');
    const shaA = fragment(
      root,
      'a-first.md',
      ['"@qontinui/ui-bridge": patch'],
      'First entry.\n\nWith a second paragraph.'
    );
    apply(root);
    const file = path.join(root, 'packages/ui-bridge/CHANGELOG.md');
    const first = readFileSync(file, 'utf8');
    assert.equal(
      first,
      `${HEADER}\n\n## 0.85.0\n\n- First entry. (${shaA.slice(0, 12)})\n\n  With a second paragraph.\n- Second entry. (${shaB.slice(0, 12)})\n`
    );
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.0');
    const shaC = fragment(root, 'c-third.md', ['"@qontinui/ui-bridge": patch'], 'Third entry.');
    apply(root);
    const second = readFileSync(file, 'utf8');
    assert.equal(
      second,
      `${HEADER}\n\n## 0.85.1\n\n- Third entry. (${shaC.slice(0, 12)})\n\n${first.slice(HEADER.length + 2)}`
    );
    assert.ok(
      second.indexOf('## 0.85.1') < second.indexOf('## 0.85.0'),
      'the newest section is not first'
    );

    // A shallow clone: `git log --diff-filter=A` would answer the boundary commit.
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.1');
    fragment(root, 'd-fourth.md', ['"@qontinui/ui-bridge": patch']);
    const shallow = path.join(TMP, 'case7-shallow');
    sh(TMP, 'git', ['clone', '-q', '--depth', '1', `file://${root}`, shallow]);
    const r = release(shallow, ['apply']);
    assert.equal(r.status, 2, `shallow apply exited ${r.status}`);
    assert.match(r.stderr, /shallow/);
  }
);

test('8', 'apply deletes exactly the consumed fragments; README.md and other files survive', () => {
  const root = makeRepo('case8');
  writeFileSync(path.join(root, '.changeset/config.json'), '{}\n');
  fragment(root, 'x-feature.md', ['"@qontinui/ui-bridge-native": patch']);
  fragment(root, 'y-no-release.md', []);
  apply(root);
  assert.equal(existsSync(path.join(root, '.changeset/x-feature.md')), false);
  assert.equal(existsSync(path.join(root, '.changeset/y-no-release.md')), false);
  assert.equal(
    readFileSync(path.join(root, '.changeset/README.md'), 'utf8'),
    readFileSync(path.join(REPO, '.changeset/README.md'), 'utf8')
  );
  assert.equal(existsSync(path.join(root, '.changeset/config.json')), true);
  assert.equal(pkg(root, 'packages/ui-bridge-native').version, '0.17.1');

  // An empty-frontmatter fragment alone is consumed and releases nothing.
  commitAll(root, 'chore(release): @qontinui/ui-bridge-native@0.17.1');
  fragment(root, 'z-docs-only.md', []);
  const r = apply(root);
  assert.match(r.stdout, /no package is released/);
  assert.equal(existsSync(path.join(root, '.changeset/z-docs-only.md')), false);
  assert.equal(sh(root, 'git', ['status', '--porcelain']).stdout, ' D .changeset/z-docs-only.md\n');
  // No fragment pending now: exit 3.
  commitAll(root, 'chore: consume z-docs-only');
  assert.equal(release(root, ['apply']).status, 3);

  // Uncommitted changes in a path apply writes are refused, with nothing written,
  // so a rerun can never double-bump.
  fragment(root, 'w-again.md', ['"@qontinui/ui-bridge-native": patch']);
  const nativeJson = path.join(root, 'packages/ui-bridge-native/package.json');
  writeJson(nativeJson, { ...pkg(root, 'packages/ui-bridge-native'), description: 'dirty' });
  const dirty = release(root, ['apply']);
  assert.equal(dirty.status, 2, `dirty apply exited ${dirty.status}`);
  assert.match(dirty.stderr, /uncommitted changes/);
  assert.equal(
    sh(root, 'git', ['status', '--porcelain']).stdout,
    ' M packages/ui-bridge-native/package.json\n'
  );
  assert.equal(pkg(root, 'packages/ui-bridge-native').version, '0.17.1');
});

/**
 * A tag fixture: a bare `origin`, tags for the pre-cutover versions, a
 * feature commit with three fragments, a release PR (head H) and its
 * rebase-land on main (L != H, after an unrelated commit).
 *   lateFragment: a further fragment lands on main before the release does,
 *                 so the landed release commit is not apply(parent)
 *   extraEdit:    the release commit carries one edit beyond apply(parent)
 */
function tagFixture(name, { extraTags = [], lateFragment = false, extraEdit = false } = {}) {
  const packages = basePackages();
  delete packages['packages/ui-bridge-native'];
  delete packages['packages/ui-bridge-scene'];
  const root = makeRepo(name, { packages });
  const remote = path.join(TMP, `${name}-origin.git`);
  sh(TMP, 'git', ['init', '-q', '--bare', '-b', 'main', remote]);
  sh(root, 'git', ['remote', 'add', 'origin', remote]);
  sh(root, 'git', ['push', '-q', 'origin', 'main']);
  for (const t of [
    'ui-bridge-headless-v0.9.0',
    'ui-bridge-v0.84.0',
    'ui-bridge-server-v0.10.0',
    'ui-bridge-python-v0.5.0',
    ...extraTags,
  ]) {
    sh(root, 'git', ['tag', t]);
    sh(root, 'git', ['push', '-q', 'origin', `refs/tags/${t}`]);
  }
  fragment(root, 'headless.md', ['"@qontinui/ui-bridge-headless": minor']);
  fragment(root, 'sdk.md', ['"@qontinui/ui-bridge": minor', '"@qontinui/ui-bridge-server": patch']);
  sh(root, 'git', ['push', '-q', 'origin', 'main']);

  sh(root, 'git', ['checkout', '-q', '-b', 'release-pr']);
  apply(root);
  if (extraEdit) writeFileSync(path.join(root, 'packages/ui-bridge/EXTRA.md'), 'extra\n');
  const head = commitAll(
    root,
    'chore(release): @qontinui/ui-bridge@0.85.0, @qontinui/ui-bridge-headless@0.10.0, @qontinui/ui-bridge-server@0.10.1'
  );
  sh(root, 'git', ['push', '-q', 'origin', 'release-pr']);

  sh(root, 'git', ['checkout', '-q', 'main']);
  writeFileSync(path.join(root, 'NOTES.md'), 'unrelated\n');
  commitAll(root, 'docs: an unrelated land');
  // The late fragment names a package the release does not touch, so the
  // recovery below can release it alone.
  if (lateFragment) fragment(root, 'late.md', ['"ui-bridge-python": patch']);
  sh(root, 'git', ['cherry-pick', head]);
  const landed = gitOut(root, 'rev-parse', 'HEAD');
  sh(root, 'git', ['push', '-q', 'origin', 'main']);

  const fake = path.join(TMP, 'fake-view.mjs');
  writeFileSync(
    fake,
    "const a = process.argv.slice(2); if (a[1] === 'version') console.log(a[0].slice(a[0].lastIndexOf('@') + 1)); process.exit(0);\n"
  );
  const env = {
    RELEASE_NPM_VIEW: `${process.execPath} ${fake}`,
    RELEASE_PYPI_VIEW: `${process.execPath} ${fake}`,
    RELEASE_POLL_SECS: '0',
    RELEASE_WAIT_SECS: '5',
  };
  return { root, remote, head, landed, env };
}

/** The stub-registry env for a tag fixture already built at `root`. */
function fx9env() {
  return {
    RELEASE_NPM_VIEW: `${process.execPath} ${path.join(TMP, 'fake-view.mjs')}`,
    RELEASE_PYPI_VIEW: `${process.execPath} ${path.join(TMP, 'fake-view.mjs')}`,
    RELEASE_POLL_SECS: '0',
    RELEASE_WAIT_SECS: '5',
  };
}

function remoteTags(remote) {
  const out = new Map();
  for (const line of gitOut(TMP, 'ls-remote', '--tags', remote).split('\n').filter(Boolean)) {
    const [sha, ref] = line.split('\t');
    out.set(ref.replace('refs/tags/', ''), sha);
  }
  return out;
}

test(
  '9',
  'tag: release commit found by content after a rebase-land, pre-cutover reported, dependency order, refusal',
  () => {
    const { root, remote, head, landed, env } = tagFixture('case9');
    assert.notEqual(head, landed, 'the fixture did not rewrite the sha');
    const tagsBefore = remoteTags(remote);

    const dry = release(root, ['tag', '--dry-run'], env);
    assert.equal(dry.status, 0, `dry-run exited ${dry.status}: ${dry.stderr}`);
    assert.deepEqual(remoteTags(remote), tagsBefore, 'dry-run pushed a tag');

    const r = release(root, ['tag'], env);
    assert.equal(r.status, 0, `tag exited ${r.status}: ${r.stderr}${r.stdout}`);
    const tags = remoteTags(remote);
    for (const t of [
      'ui-bridge-headless-v0.10.0',
      'ui-bridge-v0.85.0',
      'ui-bridge-server-v0.10.1',
    ]) {
      assert.equal(tags.get(t), landed, `${t} is not at the landed release commit`);
    }
    assert.match(r.stdout, /untagged-pre-cutover {2}create-ui-bridge-wrapper-v0\.1\.0/);
    assert.equal(tags.has('create-ui-bridge-wrapper-v0.1.0'), false);
    const pushed = [...r.stdout.matchAll(/^pushed {2}(\S+)/gm)].map((m) => m[1]);
    assert.deepEqual(pushed, [
      'ui-bridge-headless-v0.10.0',
      'ui-bridge-v0.85.0',
      'ui-bridge-server-v0.10.1',
    ]);
    assert.match(
      r.stdout,
      /ui-bridge-server-v0\.10\.1 at [0-9a-f]{12}: @qontinui\/ui-bridge-server@0\.10\.1 read back on npm/
    );

    assert.equal(release(root, ['tag'], env).status, 6, 'a second run found something to tag');

    // A version not above the package's highest existing tag is refused, and nothing is pushed.
    const refused = tagFixture('case9-refuse', { extraTags: ['ui-bridge-v0.90.0'] });
    const before = remoteTags(refused.remote);
    const rr = release(refused.root, ['tag'], refused.env);
    assert.equal(rr.status, 4, `refusal exited ${rr.status}: ${rr.stderr}`);
    assert.match(
      rr.stderr,
      /ui-bridge-v0\.85\.0 is not above the highest existing tag ui-bridge-v0\.90\.0/
    );
    assert.deepEqual(remoteTags(refused.remote), before);

    // (a) A fragment landed between cut and land: the landed release commit is
    // not apply(parent). It is named, never tagged, not called pre-cutover, exit 4.
    // (b) A release commit with one edit beyond apply(parent): the same.
    for (const [label, opts] of [
      ['case9-late', { lateFragment: true }],
      ['case9-extra', { extraEdit: true }],
    ]) {
      const fx = tagFixture(label, opts);
      const tagsAt = remoteTags(fx.remote);
      const out = release(fx.root, ['tag'], fx.env);
      assert.equal(out.status, 4, `${label}: exit ${out.status}: ${out.stderr}${out.stdout}`);
      assert.match(
        out.stdout,
        new RegExp(
          `release-commit-not-reproducible ${fx.landed.slice(0, 12)} \\(tree != apply\\(parent\\)\\); not tagged`
        ),
        `${label}: the unreproducible release commit is not named`
      );
      assert.doesNotMatch(out.stdout, /untagged-pre-cutover {2}ui-bridge-v0\.85\.0/);
      assert.match(out.stderr, /add a \.changeset fragment naming "@qontinui\/ui-bridge"/);
      assert.deepEqual(remoteTags(fx.remote), tagsAt, `${label}: a tag was pushed`);
    }

    // Recovery, on the late-fragment fixture. The refusal is per package:
    // (1) a fresh reproducible release of an unrelated package is tagged,
    // while the stuck packages stay refused (exit 4).
    const late = path.join(TMP, 'case9-late');
    const landRelease = (subject) => {
      apply(late);
      const sha = commitAll(late, `chore(release): ${subject}`);
      sh(late, 'git', ['push', '-q', 'origin', 'main']);
      return sha;
    };
    const lateRemote = path.join(TMP, 'case9-late-origin.git');
    const pyRelease = landRelease('ui-bridge-python@0.5.1');
    const one = release(late, ['tag'], fx9env());
    assert.equal(one.status, 4, `recovery 1: exit ${one.status}: ${one.stderr}${one.stdout}`);
    let lateTags = remoteTags(lateRemote);
    assert.equal(
      lateTags.get('ui-bridge-python-v0.5.1'),
      pyRelease,
      'the unrelated release was not tagged'
    );
    assert.equal(lateTags.has('ui-bridge-v0.85.0'), false);
    assert.match(
      one.stdout,
      /ui-bridge-python-v0\.5\.1 at [0-9a-f]{12}: ui-bridge-python@0\.5\.1 read back on PyPI/
    );
    assert.match(one.stderr, /refused: ui-bridge-v0\.85\.0 /);

    // (2) a fresh release naming the stuck packages supersedes their
    // unreproducible versions: the new versions are tagged, exit 0.
    fragment(late, 'recover.md', [
      '"@qontinui/ui-bridge": patch',
      '"@qontinui/ui-bridge-headless": patch',
      '"@qontinui/ui-bridge-server": patch',
    ]);
    const recovery = landRelease('recover');
    const two = release(late, ['tag'], fx9env());
    assert.equal(two.status, 0, `recovery 2: exit ${two.status}: ${two.stderr}${two.stdout}`);
    lateTags = remoteTags(lateRemote);
    // ui-bridge is 0.86.0, not 0.85.1: F2 raises its peer floor on headless,
    // which lifts it to its breaking level (minor on 0.x).
    for (const t of [
      'ui-bridge-v0.86.0',
      'ui-bridge-headless-v0.10.1',
      'ui-bridge-server-v0.10.2',
    ]) {
      assert.equal(lateTags.get(t), recovery, `${t} is not at the recovery release`);
    }
    assert.match(
      two.stdout,
      /superseded-unreproducible ui-bridge-v0\.85\.0 \(superseded by ui-bridge-v0\.86\.0\)/
    );
    assert.equal(lateTags.has('ui-bridge-v0.85.0'), false, 'a superseded version was tagged');

    // While a refusal stands, the refused package's OLDER untagged version
    // (from a reproducible release) is held, and so is a dependent whose
    // runtime range on it excludes every tagged version (publish.yml's
    // resolvability gate would refuse it). Unrelated packages are tagged.
    const held = tagFixture('case9-held');
    fragment(held.root, 'more.md', ['"@qontinui/ui-bridge": patch']);
    apply(held.root);
    writeFileSync(path.join(held.root, 'packages/ui-bridge/EXTRA.md'), 'extra\n');
    commitAll(held.root, 'chore(release): @qontinui/ui-bridge@0.85.1');
    sh(held.root, 'git', ['push', '-q', 'origin', 'main']);
    const h = release(held.root, ['tag'], held.env);
    assert.equal(h.status, 4, `held: exit ${h.status}: ${h.stderr}${h.stdout}`);
    const heldTags = remoteTags(held.remote);
    assert.equal(
      heldTags.get('ui-bridge-headless-v0.10.0'),
      held.landed,
      'headless was not tagged'
    );
    assert.equal(heldTags.has('ui-bridge-v0.85.0'), false, 'the refused package was tagged');
    assert.equal(heldTags.has('ui-bridge-server-v0.10.1'), false, 'a held dependent was tagged');
    assert.match(
      h.stderr,
      /refused: ui-bridge-v0\.85\.0 is held: @qontinui\/ui-bridge has a standing refusal/
    );
    assert.match(
      h.stderr,
      /refused: ui-bridge-server-v0\.10\.1 is held: its dependencies range ">=0\.85\.0 <1" on @qontinui\/ui-bridge excludes every tagged version/
    );

    // A read-back UNKNOWN (5) outranks a standing refusal (4).
    const unknown = tagFixture('case9-unknown', { lateFragment: true });
    apply(unknown.root);
    commitAll(unknown.root, 'chore(release): ui-bridge-python@0.5.1');
    sh(unknown.root, 'git', ['push', '-q', 'origin', 'main']);
    const silent = path.join(TMP, 'silent-view.mjs');
    writeFileSync(silent, 'process.exit(1);\n');
    const u = release(unknown.root, ['tag'], {
      ...unknown.env,
      RELEASE_PYPI_VIEW: `${process.execPath} ${silent}`,
      RELEASE_WAIT_SECS: '0',
    });
    assert.equal(u.status, 5, `unknown: exit ${u.status}: ${u.stderr}${u.stdout}`);
    assert.match(u.stdout, /ui-bridge-python@0\.5\.1 NOT answered by PyPI/);
    assert.match(u.stderr, /refused: ui-bridge-v0\.85\.0 /);
  }
);

test(
  '10',
  'tag: two untagged releases of one package; each dependent waits on its own version',
  () => {
    // Two release commits land with no `tag` run between them. The registry
    // stub answers a version only once its tag is on the remote, which is what
    // publish.yml does, so a dependent waiting on the newer, unpushed version of
    // its dependency times out (exit 5) instead of being tagged.
    const fx = tagFixture('case10');
    fragment(fx.root, 'second.md', [
      '"@qontinui/ui-bridge": minor',
      '"@qontinui/ui-bridge-server": patch',
    ]);
    apply(fx.root);
    const second = commitAll(fx.root, 'chore(release): second');
    sh(fx.root, 'git', ['push', '-q', 'origin', 'main']);

    const byTag = path.join(TMP, 'tag-gated-view.mjs');
    writeFileSync(
      byTag,
      [
        "import { execFileSync } from 'node:child_process';",
        'const a = process.argv.slice(2);',
        "const [name, version] = a[1] === 'version' ? [a[0].slice(0, a[0].lastIndexOf('@')), a[0].slice(a[0].lastIndexOf('@') + 1)] : [a[0], a[1]];",
        "const tags = execFileSync('git', ['ls-remote', '--tags', process.env.STUB_REMOTE], { encoding: 'utf8' });",
        "const tag = `${name.slice(name.lastIndexOf('/') + 1)}-v${version}`;",
        "if (!tags.split('\\n').some((l) => l.endsWith(`refs/tags/${tag}`))) process.exit(1);",
        'console.log(version);',
        '',
      ].join('\n')
    );
    const env = {
      ...fx.env,
      RELEASE_NPM_VIEW: `${process.execPath} ${byTag}`,
      RELEASE_PYPI_VIEW: `${process.execPath} ${byTag}`,
      RELEASE_WAIT_SECS: '2',
      STUB_REMOTE: fx.remote,
    };
    const r = release(fx.root, ['tag'], env);
    assert.equal(r.status, 0, `tag exited ${r.status}: ${r.stderr}${r.stdout}`);
    const pushed = [...r.stdout.matchAll(/^pushed {2}(\S+)/gm)].map((m) => m[1]);
    assert.deepEqual(pushed, [
      'ui-bridge-headless-v0.10.0',
      'ui-bridge-v0.85.0',
      'ui-bridge-server-v0.10.1',
      'ui-bridge-v0.86.0',
      'ui-bridge-server-v0.10.2',
    ]);
    const tags = remoteTags(fx.remote);
    assert.equal(tags.get('ui-bridge-server-v0.10.1'), fx.landed);
    assert.equal(tags.get('ui-bridge-server-v0.10.2'), second);
  }
);

// ---------------------------------------------------------------- verdict

rmSync(TMP, { recursive: true, force: true });
const missing = CASES.filter((c) => !ran.includes(c));
const extra = ran.filter((c) => !CASES.includes(c));
if (missing.length || extra.length || ran.length !== CASES.length) {
  console.error(
    `case list mismatch: missing [${missing.join(', ')}], unlisted [${extra.join(', ')}]`
  );
  failed += 1;
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 || passed !== CASES.length ? 1 : 0);

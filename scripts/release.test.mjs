#!/usr/bin/env node
/**
 * Self-test of the release applier and its check (scripts/release.mjs).
 *
 * The applier decides every published version, so a defect in it ships a
 * wrong number to npm with nothing downstream to catch it. Each case below is
 * one of the Phase 2 or Phase 3 cases in the plan's "Tests that can fail" list, run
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
 * Plan: 2026-12-08-ui-bridge-feature-prs-hand-bump-the-package-version-so-concurrent-prs-conflict, Phases 2-3.
 * Case 13: plan 2026-12-11-ui-bridge-release-check-runs-nothing-through-a-symlinked-path.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmCommand } from './lib/npm-command.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SCRIPT = path.join(HERE, 'release.mjs');
const TMP = mkdtempSync(path.join(tmpdir(), 'release-test-'));
const HEADER =
  '<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->';

/**
 * The plan's Phase 2 and Phase 3 case lists (9b to 9f are follow-up fixes'
 * cases). A case missing from the run fails it.
 */
const CASES = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '5b',
  '6',
  '7',
  '8',
  '9',
  '9b',
  '9c',
  '9d',
  '9e',
  '9f',
  '10',
  '11',
  '11b',
  '11c',
  '11d',
  '12',
  '12b',
  '12c',
  '12d',
  '12e',
  '10b',
  '11e',
  '13',
];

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
  if (lock) {
    const [npm, ...pre] = npmCommand();
    sh(root, npm, [
      ...pre,
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--offline',
      '--no-audit',
      '--no-fund',
    ]);
  }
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
    const [npm, ...pre] = npmCommand();
    sh(npmDir, npm, [
      ...pre,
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

    // The sha closes an opening paragraph that wraps, and stays above a list.
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.1');
    const shaD = fragment(
      root,
      'd-wrapped.md',
      ['"@qontinui/ui-bridge": patch'],
      'Wrapped\nopening.\n\nMore.'
    );
    const shaE = fragment(
      root,
      'e-list.md',
      ['"@qontinui/ui-bridge": patch'],
      'Two\nthings:\n- one\n- two'
    );
    const others = {
      'f-numbered.md': 'Steps:\n1) one',
      'g-fence.md': 'Run:\n~~~\ncode\n~~~',
      'h-table.md': 'Cells:\n| a |\n| - |',
      'i-year.md': 'Since\n2025. It works.',
      'j-heading.md': 'Note:\n## Breaking',
      'k-quote.md': 'Said:\n> no',
      'l-rule.md': 'Above\n***\nbelow.',
      'm-opens-fence.md': '```\ncode\n```',
      'n-opens-table.md': '| a |\n| - |',
      'o-opens-list.md': '- one\n- two',
      'p-bare-table.md': 'Cells:\na | b\n- | -\n1 | 2',
      'q-opens-bare-table.md': 'a | b\n--|--',
      'r-comment.md': 'Note:\n<!--\nhidden\n-->',
      's-opens-rule.md': '***',
      't-setext.md': 'Title\n---\nDetails.',
      'u-inline-ticks.md': '```x``` is gone.',
      'v-tag.md': 'Note:\n<Section>\nx',
      'w-autolink.md': '<https://example.com> documents this.',
    };
    const shas = Object.entries(others).map(([name, body]) =>
      fragment(root, name, ['"@qontinui/ui-bridge": patch'], body).slice(0, 12)
    );
    apply(root);
    assert.ok(
      readFileSync(file, 'utf8').startsWith(
        `${HEADER}\n\n## 0.85.2\n\n- Wrapped\n  opening. (${shaD.slice(0, 12)})\n\n  More.\n- Two\n  things: (${shaE.slice(0, 12)})\n  - one\n  - two\n` +
          `- Steps: (${shas[0]})\n  1) one\n- Run: (${shas[1]})\n  ~~~\n  code\n  ~~~\n` +
          `- Cells: (${shas[2]})\n  | a |\n  | - |\n- Since\n  2025. It works. (${shas[3]})\n` +
          `- Note: (${shas[4]})\n  ## Breaking\n- Said: (${shas[5]})\n  > no\n` +
          `- Above (${shas[6]})\n  ***\n  below.\n` +
          `- (${shas[7]})\n\n  \`\`\`\n  code\n  \`\`\`\n` +
          `- (${shas[8]})\n\n  | a |\n  | - |\n` +
          `- (${shas[9]})\n\n  - one\n  - two\n` +
          `- Cells: (${shas[10]})\n  a | b\n  - | -\n  1 | 2\n` +
          `- (${shas[11]})\n\n  a | b\n  --|--\n` +
          `- Note: (${shas[12]})\n  <!--\n  hidden\n  -->\n` +
          `- (${shas[13]})\n\n  ***\n` +
          `- Title (${shas[14]})\n  ---\n  Details.\n` +
          `- \`\`\`x\`\`\` is gone. (${shas[15]})\n` +
          `- Note: (${shas[16]})\n  <Section>\n  x\n` +
          `- <https://example.com> documents this. (${shas[17]})\n`
      ),
      readFileSync(file, 'utf8').slice(0, 3000)
    );

    // A shallow clone: `git log --diff-filter=A` would answer the boundary commit.
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.2');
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
 * What every registry stub answers for `<name> dist-tags.latest`: the highest
 * version tagged on the fixture's `origin`, as if each publish had finished in
 * order. The stub runs in the fixture's root, and has no node_modules.
 */
const LATEST_TAG = path.join(TMP, 'latest-tag.mjs');
writeFileSync(
  LATEST_TAG,
  [
    "import { execFileSync } from 'node:child_process';",
    'export function answerLatest(name) {',
    "  const prefix = `refs/tags/${name.slice(name.lastIndexOf('/') + 1)}-v`;",
    "  const out = execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' });",
    "  const versions = out.split('\\n').map((l) => l.split('\\t')[1] ?? '').filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length));",
    "  const key = (v) => v.split('.').map(Number);",
    '  versions.sort((a, b) => { const [x, y] = [key(a), key(b)]; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });',
    '  console.log(versions.pop());',
    '  process.exit(0);',
    '}',
    '',
  ].join('\n')
);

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
    "import { answerLatest } from './latest-tag.mjs'; const a = process.argv.slice(2); if (a[1] === 'dist-tags.latest') answerLatest(a[0]); if (a[1] === 'version') console.log(a[0].slice(a[0].lastIndexOf('@') + 1)); process.exit(0);\n"
  );
  const env = {
    RELEASE_NPM_VIEW: `node ${fake}`,
    RELEASE_PYPI_VIEW: `node ${fake}`,
    RELEASE_POLL_SECS: '0',
    RELEASE_WAIT_SECS: '5',
  };
  return { root, remote, head, landed, env };
}

/** The stub-registry env for a tag fixture already built at `root`. */
function fx9env() {
  return {
    RELEASE_NPM_VIEW: `node ${path.join(TMP, 'fake-view.mjs')}`,
    RELEASE_PYPI_VIEW: `node ${path.join(TMP, 'fake-view.mjs')}`,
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
      RELEASE_PYPI_VIEW: `node ${silent}`,
      RELEASE_WAIT_SECS: '0',
    });
    assert.equal(u.status, 5, `unknown: exit ${u.status}: ${u.stderr}${u.stdout}`);
    assert.match(u.stdout, /ui-bridge-python@0\.5\.1 NOT answered by PyPI/);
    assert.match(u.stderr, /refused: ui-bridge-v0\.85\.0 /);
  }
);

test(
  '9b',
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
        "import { answerLatest } from './latest-tag.mjs';",
        'const a = process.argv.slice(2);',
        "if (a[1] === 'dist-tags.latest') answerLatest(a[0]);",
        "if (a[1] === 'name') process.exit(0); // npm holds every name here",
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
      RELEASE_NPM_VIEW: `node ${byTag}`,
      RELEASE_PYPI_VIEW: `node ${byTag}`,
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

test(
  '9c',
  'tag: a name npm has never held is not tagged, its dependents are held, UNKNOWN pushes nothing',
  () => {
    // The stub: `<name> name` answers E404 for STUB_404, fails with no E404 for
    // STUB_UNKNOWN; a version is always answered.
    const view = path.join(TMP, 'names-view.mjs');
    writeFileSync(
      view,
      [
        "import { answerLatest } from './latest-tag.mjs';",
        'const [spec, field] = process.argv.slice(2);',
        "if (field === 'dist-tags.latest') answerLatest(spec);",
        "if (field === 'version') { console.log(spec.slice(spec.lastIndexOf('@') + 1)); process.exit(0); }",
        // Like npm, a silent loglevel (in any case) fails without printing why.
        "const silent = Object.entries(process.env).some(([k, v]) => k.toLowerCase() === 'npm_config_loglevel' && v === 'silent');",
        "if (spec === process.env.STUB_404) { if (!silent) console.error('npm error code E404'); process.exit(1); }",
        "if (spec === process.env.STUB_UNKNOWN) { console.error('npm error code ETIMEDOUT'); process.exit(1); }",
        '',
      ].join('\n')
    );
    const fx = tagFixture('case9c');
    const before = remoteTags(fx.remote);
    const env = { ...fx.env, RELEASE_NPM_VIEW: `node ${view}` };

    const unknown = release(fx.root, ['tag'], { ...env, STUB_UNKNOWN: '@qontinui/ui-bridge' });
    assert.equal(unknown.status, 5, `unknown: exit ${unknown.status}: ${unknown.stderr}`);
    assert.match(
      unknown.stderr,
      /npm did not say whether it holds @qontinui\/ui-bridge \(UNKNOWN\)/
    );
    assert.deepEqual(remoteTags(fx.remote), before, 'an UNKNOWN name still pushed a tag');

    const missing = release(fx.root, ['tag'], {
      ...env,
      RELEASE_NPM_VIEW: path.join(TMP, 'no-such-npm'),
    });
    assert.equal(missing.status, 2, `missing npm: exit ${missing.status}: ${missing.stderr}`);
    assert.match(missing.stderr, /cannot run .*no-such-npm/);

    // server is a leaf: the other packages are tagged and the run is clean.
    // An inherited uppercase loglevel must not hide the E404 either.
    const upper = release(fx.root, ['tag', '--dry-run'], {
      ...env,
      STUB_404: '@qontinui/ui-bridge-server',
      NPM_CONFIG_LOGLEVEL: 'silent',
    });
    assert.equal(upper.status, 0, `upper: exit ${upper.status}: ${upper.stderr}${upper.stdout}`);

    // Run as `npm run --silent` runs it: the E404 must still be read as an answer.
    const leaf = release(fx.root, ['tag'], {
      ...env,
      STUB_404: '@qontinui/ui-bridge-server',
      npm_config_loglevel: 'silent',
    });
    assert.equal(leaf.status, 0, `leaf: exit ${leaf.status}: ${leaf.stderr}${leaf.stdout}`);
    assert.match(leaf.stdout, /first-publish-pending {2}ui-bridge-server-v0\.10\.1 {2}/);
    const tags = remoteTags(fx.remote);
    assert.equal(tags.get('ui-bridge-v0.85.0'), fx.landed);
    assert.equal(tags.has('ui-bridge-server-v0.10.1'), false, 'a never-published name was tagged');
    const again = release(fx.root, ['tag'], { ...env, STUB_404: '@qontinui/ui-bridge-server' });
    assert.equal(again.status, 6, `again: exit ${again.status}: ${again.stderr}${again.stdout}`);

    // Once npm holds the name, the same command tags it.
    const after = release(fx.root, ['tag'], env);
    assert.equal(after.status, 0, `after: exit ${after.status}: ${after.stderr}${after.stdout}`);
    assert.equal(remoteTags(fx.remote).get('ui-bridge-server-v0.10.1'), fx.landed);

    // A dependent whose range needs the unpublished name is held, exit 4.
    const dep = tagFixture('case9c-dep');
    const h = release(dep.root, ['tag'], { ...env, STUB_404: '@qontinui/ui-bridge' });
    assert.equal(h.status, 4, `dependent: exit ${h.status}: ${h.stderr}${h.stdout}`);
    const depTags = remoteTags(dep.remote);
    assert.equal(depTags.get('ui-bridge-headless-v0.10.0'), dep.landed);
    assert.equal(depTags.has('ui-bridge-v0.85.0'), false);
    assert.equal(depTags.has('ui-bridge-server-v0.10.1'), false);
    assert.match(h.stderr, /refused: ui-bridge-server-v0\.10\.1 is held: .* is not on npm yet/);

    // An existing tag does not prove the name is on npm: headless 0.10.0 is
    // tagged above, and ui-bridge's range on it is satisfied by that tag.
    const tagged = release(dep.root, ['tag'], { ...env, STUB_404: '@qontinui/ui-bridge-headless' });
    assert.equal(tagged.status, 4, `tagged: exit ${tagged.status}: ${tagged.stderr}`);
    assert.equal(remoteTags(dep.remote).has('ui-bridge-v0.85.0'), false);
    assert.match(tagged.stderr, /ui-bridge-v0.85.0 is held: .* is not on npm yet/);

    // A never-published package the checkout no longer has does not stop the rest.
    rmSync(path.join(dep.root, 'packages/ui-bridge-server'), { recursive: true });
    const gone = release(dep.root, ['tag', '--dry-run'], {
      ...env,
      STUB_404: '@qontinui/ui-bridge-server',
    });
    assert.equal(gone.status, 0, `gone: exit ${gone.status}: ${gone.stderr}${gone.stdout}`);
    assert.match(gone.stdout, /would tag {2}ui-bridge-v0.85.0 /);
  }
);

test('9d', 'tag: a rerun waits for a dependency an earlier run tagged but npm lacks', () => {
  // The stub answers every version except STUB_ABSENT.
  const view = path.join(TMP, 'absent-view.mjs');
  writeFileSync(
    view,
    [
      "import { answerLatest } from './latest-tag.mjs';",
      'const [spec, field] = process.argv.slice(2);',
      "if (field === 'dist-tags.latest') answerLatest(spec);",
      "if (field === 'name') process.exit(0);",
      'if (spec === process.env.STUB_ABSENT) process.exit(1);',
      "console.log(spec.slice(spec.lastIndexOf('@') + 1));",
      '',
    ].join('\n')
  );
  const fx = tagFixture('case9d');
  const env = {
    ...fx.env,
    RELEASE_NPM_VIEW: `node ${view}`,
    RELEASE_WAIT_SECS: '0',
    STUB_ABSENT: '@qontinui/ui-bridge@0.85.0',
  };
  // The first run tags ui-bridge and times out on it; so does the rerun, which
  // did not push that tag itself. Neither may push the dependent.
  for (const run of ['first', 'rerun']) {
    const r = release(fx.root, ['tag'], env);
    assert.equal(r.status, 5, `${run}: exit ${r.status}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /timed out: @qontinui\/ui-bridge@0\.85\.0 was not answered/);
    const tags = remoteTags(fx.remote);
    assert.equal(tags.get('ui-bridge-v0.85.0'), fx.landed, `${run}: ui-bridge is not tagged`);
    assert.equal(tags.has('ui-bridge-server-v0.10.1'), false, `${run}: the dependent was tagged`);
  }

  // 0.85.0 never publishes. A newer ui-bridge still goes out, although the
  // dependent of 0.85.0 sorts before it; the next rerun then takes the newer
  // version, and does not need 0.85.0.
  fragment(fx.root, 'fix.md', ['"@qontinui/ui-bridge": patch']);
  apply(fx.root);
  const fix = commitAll(fx.root, 'chore(release): fix');
  sh(fx.root, 'git', ['push', '-q', 'origin', 'main']);
  const forward = release(fx.root, ['tag'], env);
  assert.equal(forward.status, 5, `forward: exit ${forward.status}: ${forward.stderr}`);
  assert.equal(remoteTags(fx.remote).get('ui-bridge-v0.85.1'), fix, 'the fix was not tagged');
  assert.equal(remoteTags(fx.remote).has('ui-bridge-server-v0.10.1'), false);

  const after = release(fx.root, ['tag'], env);
  assert.equal(after.status, 0, `after: exit ${after.status}: ${after.stderr}${after.stdout}`);
  assert.equal(remoteTags(fx.remote).get('ui-bridge-server-v0.10.1'), fx.landed);
});

const SERVER = '@qontinui/ui-bridge-server';
const pushedTags = (r) => [...r.stdout.matchAll(/^pushed {2}(\S+)/gm)].map((m) => m[1]);
/** The summary's lines on `name`'s `latest`. */
const latestLines = (r, name) =>
  r.stdout.split('\n').filter((l) => l.startsWith(`  ${name} latest: `));

/** Land one more release commit per entry of `releases`, each from one fragment. */
function landReleases(fx, releases) {
  releases.forEach((lines, i) => {
    fragment(fx.root, `more-${i}.md`, lines);
    apply(fx.root);
    commitAll(fx.root, `chore(release): more ${i}`);
  });
  sh(fx.root, 'git', ['push', '-q', 'origin', 'main']);
}

test('9e', "tag: a package's next version is pushed once npm answers its previous one", () => {
  // The stub logs, for each version asked, the tags on the remote at that
  // moment, and answers every version but STUB_ABSENT, which it answers once the
  // tag STUB_UNTIL is there. 0.10.1, 0.10.2 and
  // 0.10.3 of ui-bridge-server are pending.
  const view = path.join(TMP, 'order-view.mjs');
  writeFileSync(
    view,
    [
      "import { execFileSync } from 'node:child_process';",
      "import { appendFileSync } from 'node:fs';",
      "import { answerLatest } from './latest-tag.mjs';",
      'const [spec, field] = process.argv.slice(2);',
      "if (field === 'dist-tags.latest') answerLatest(spec);",
      "if (field === 'name') process.exit(0);",
      "const tags = execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' });",
      "const names = tags.split('\\n').filter(Boolean).map((l) => l.split('refs/tags/')[1]);",
      'if (spec === process.env.STUB_ABSENT && !names.includes(process.env.STUB_UNTIL)) process.exit(1);',
      'if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, `${JSON.stringify({ spec, names })}\\n`);',
      "console.log(spec.slice(spec.lastIndexOf('@') + 1));",
      '',
    ].join('\n')
  );
  const pending = (name) => {
    const fx = tagFixture(name);
    landReleases(fx, [[`"${SERVER}": patch`], [`"${SERVER}": patch`]]);
    const env = { ...fx.env, RELEASE_NPM_VIEW: `node ${view}`, RELEASE_WAIT_SECS: '0' };
    return { ...fx, env };
  };
  const three = ['0.10.1', '0.10.2', '0.10.3'].map((v) => `ui-bridge-server-v${v}`);
  const serverTags = (r) => pushedTags(r).filter((t) => t.startsWith('ui-bridge-server-'));

  const fx = pending('case9e');
  const log = path.join(TMP, 'case9e.log');
  const r = release(fx.root, ['tag'], { ...fx.env, STUB_LOG: log });
  assert.equal(r.status, 0, `tag exited ${r.status}: ${r.stderr}${r.stdout}`);
  assert.deepEqual(serverTags(r), three);
  const asked = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  for (const [version, next] of [
    ['0.10.1', three[1]],
    ['0.10.2', three[2]],
  ]) {
    const first = asked.find((a) => a.spec === `${SERVER}@${version}`);
    assert.ok(first, `${version} was never asked`);
    assert.equal(first.names.includes(next), false, `${next} was pushed before npm had ${version}`);
  }
  assert.deepEqual(latestLines(r, SERVER), [`  ${SERVER} latest: 0.10.3`]);

  // npm never answers 0.10.1: no later version may overtake it in this run.
  for (const name of ['case9e-silent', 'case9e-late', 'case9e-between']) {
    const silent = pending(name);
    const env = { ...silent.env, STUB_ABSENT: `${SERVER}@0.10.1` };
    const s = release(silent.root, ['tag'], env);
    assert.equal(s.status, 5, `${name}: exit ${s.status}: ${s.stderr}${s.stdout}`);
    assert.deepEqual(serverTags(s), three.slice(0, 1));
    assert.match(
      s.stderr,
      /timed out: @qontinui\/ui-bridge-server@0\.10\.1, its previous version, was not answered by npm/
    );
    assert.match(s.stderr, /held: ui-bridge-server-v0\.10\.2 was not pushed/);
    const [line, ...rest] = latestLines(s, SERVER);
    assert.deepEqual(rest, []);
    assert.match(line, /not checked, npm did not answer 0\.10\.1; expected 0\.10\.1/);

    if (name === 'case9e-late') {
      // It published in the meantime: the rerun goes on, and is clean.
      const late = release(silent.root, ['tag'], silent.env);
      assert.equal(late.status, 0, `late: exit ${late.status}: ${late.stderr}${late.stdout}`);
      assert.deepEqual(serverTags(late), three.slice(1));
      assert.deepEqual(latestLines(late, SERVER), [`  ${SERVER} latest: 0.10.3`]);
      continue;
    }
    if (name === 'case9e-between') {
      // It publishes after it was overtaken, but before `latest` is read, so
      // that read is final.
      const mid = release(silent.root, ['tag'], { ...env, STUB_UNTIL: three[2] });
      assert.equal(mid.status, 0, `between: exit ${mid.status}: ${mid.stderr}${mid.stdout}`);
      assert.match(mid.stderr, /pushing ui-bridge-server-v0\.10\.2 anyway/);
      assert.deepEqual(latestLines(mid, SERVER), [`  ${SERVER} latest: 0.10.3`]);
      continue;
    }
    // It may never publish, so the rerun goes on without it, and says that
    // `latest` can still move back.
    const again = release(silent.root, ['tag'], env);
    assert.equal(again.status, 5, `again: exit ${again.status}: ${again.stderr}${again.stdout}`);
    assert.deepEqual(serverTags(again), three.slice(1));
    assert.match(
      again.stderr,
      /ui-bridge-server@0\.10\.1, tagged by an earlier run, .* pushing ui-bridge-server-v0\.10\.2 anyway/
    );
    const [moved, ...more] = latestLines(again, SERVER);
    assert.deepEqual(more, []);
    assert.match(moved, /UNKNOWN, 0\.10\.1 may still publish and take it/);
    assert.match(moved, /npm view @qontinui\/ui-bridge-server dist-tags\.latest/);
  }

  // PyPI orders versions itself, so a Python version waits for nothing.
  const py = tagFixture('case9e-python');
  landReleases(py, [['"ui-bridge-python": patch'], ['"ui-bridge-python": patch']]);
  const pypi = path.join(TMP, 'no-pypi-view.mjs');
  writeFileSync(pypi, 'process.exit(1);\n');
  const p = release(py.root, ['tag'], {
    ...py.env,
    RELEASE_NPM_VIEW: `node ${view}`,
    RELEASE_PYPI_VIEW: `node ${pypi}`,
    RELEASE_WAIT_SECS: '0',
    STUB_ABSENT: 'ui-bridge-python@0.5.0',
  });
  assert.equal(p.status, 5, `python: exit ${p.status}: ${p.stderr}${p.stdout}`);
  assert.deepEqual(
    pushedTags(p).filter((t) => t.startsWith('ui-bridge-python-')),
    ['ui-bridge-python-v0.5.1', 'ui-bridge-python-v0.5.2']
  );
  assert.doesNotMatch(p.stderr, /tagged by an earlier run/, 'npm was asked about a PyPI package');
  assert.deepEqual(latestLines(p, 'ui-bridge-python'), []);
});

test('9f', "tag: npm's `latest` below the highest pushed version fails the run", () => {
  // STUB_LATEST maps a package to what `latest` answers, one value per call and
  // the last one for good; 'FAIL' exits 1. Any other package is as it should be.
  // Every version is answered but STUB_ABSENT.
  const view = path.join(TMP, 'latest-view.mjs');
  writeFileSync(
    view,
    [
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { answerLatest } from './latest-tag.mjs';",
      'const [spec, field] = process.argv.slice(2);',
      "if (field === 'name') process.exit(0);",
      'if (spec === process.env.STUB_ABSENT) process.exit(1);',
      "if (field === 'version') { console.log(spec.slice(spec.lastIndexOf('@') + 1)); process.exit(0); }",
      "const answers = JSON.parse(process.env.STUB_LATEST ?? '{}')[spec];",
      'if (!answers) answerLatest(spec);',
      "const count = `${process.env.STUB_COUNT}-${spec.slice(spec.lastIndexOf('/') + 1)}`;",
      "const n = existsSync(count) ? Number(readFileSync(count, 'utf8')) : 0;",
      'writeFileSync(count, String(n + 1));',
      'const answer = answers[Math.min(n, answers.length - 1)];',
      "if (answer === 'FAIL') process.exit(1);",
      'console.log(answer);',
      '',
    ].join('\n')
  );
  const tag = (name, latest, { waitSecs = '0', absent = '' } = {}) => {
    const fx = tagFixture(`case9f-${name}`);
    return release(fx.root, ['tag'], {
      ...fx.env,
      RELEASE_NPM_VIEW: `node ${view}`,
      RELEASE_WAIT_SECS: waitSecs,
      STUB_LATEST: JSON.stringify(latest),
      STUB_ABSENT: absent,
      STUB_COUNT: path.join(TMP, `case9f-${name}-count`),
    });
  };
  const SDK = '@qontinui/ui-bridge';
  const wrongServer = new RegExp(
    `wrong latest: npm's latest for ${SERVER} is 0\\.10\\.0, below 0\\.10\\.1, .*fragment naming "${SERVER}"`
  );

  const low = tag('low', { [SERVER]: ['0.10.0'] });
  assert.equal(low.status, 7, `low: exit ${low.status}: ${low.stderr}${low.stdout}`);
  assert.match(low.stderr, wrongServer);
  assert.equal(latestLines(low, SERVER).length, 1);
  assert.match(latestLines(low, SERVER)[0], /WRONG, it is 0\.10\.0 and must be 0\.10\.1/);
  assert.deepEqual(latestLines(low, SDK), [`  ${SDK} latest: 0.85.0`]);

  // A `latest` that lags the version is asked again.
  const lag = tag('lag', { [SERVER]: ['0.10.0', 'FAIL', '0.10.1'] }, { waitSecs: '30' });
  assert.equal(lag.status, 0, `lag: exit ${lag.status}: ${lag.stderr}${lag.stdout}`);
  assert.deepEqual(latestLines(lag, SERVER), [`  ${SERVER} latest: 0.10.1`]);

  const high = tag('high', { [SERVER]: ['0.11.0'] });
  assert.equal(high.status, 0, `high: exit ${high.status}: ${high.stderr}${high.stdout}`);

  for (const [name, answer] of [
    ['fails', 'FAIL'],
    ['empty', ''],
  ]) {
    const r = tag(name, { [SERVER]: [answer] });
    assert.equal(r.status, 5, `${name}: exit ${r.status}: ${r.stderr}${r.stdout}`);
    assert.doesNotMatch(`${r.stdout}${r.stderr}`, /WRONG|wrong latest/);
    assert.equal(latestLines(r, SERVER).length, 1);
    assert.match(
      latestLines(r, SERVER)[0],
      /UNKNOWN.*expected 0\.10\.1, check it with "npm view @qontinui\/ui-bridge-server dist-tags\.latest"/
    );
  }

  // Nor does an overtaken version that may still publish hide a wrong `latest`.
  const passed = tag('passed', { [SERVER]: ['0.9.0'] }, { absent: `${SERVER}@0.10.0` });
  assert.equal(passed.status, 7, `passed: exit ${passed.status}: ${passed.stderr}`);
  assert.match(passed.stderr, /pushing ui-bridge-server-v0\.10\.1 anyway/);
  assert.match(latestLines(passed, SERVER)[0], /WRONG, it is 0\.9\.0 and must be 0\.10\.1/);

  // A wrong `latest` outranks an UNKNOWN one, and both are reported.
  const both = tag('both', { [SERVER]: ['0.10.0'], [SDK]: ['FAIL'] });
  assert.equal(both.status, 7, `both: exit ${both.status}: ${both.stderr}${both.stdout}`);
  assert.match(both.stderr, wrongServer);
  assert.match(latestLines(both, SERVER)[0], /WRONG/);
  assert.match(latestLines(both, SDK)[0], /UNKNOWN/);

  // It outranks a standing refusal too.
  const HEADLESS = '@qontinui/ui-bridge-headless';
  const refused = tagFixture('case9f-refused', { lateFragment: true });
  landReleases(refused, [[`"${HEADLESS}": patch`]]);
  const f = release(refused.root, ['tag'], {
    ...refused.env,
    RELEASE_NPM_VIEW: `node ${view}`,
    RELEASE_WAIT_SECS: '0',
    STUB_LATEST: JSON.stringify({ [HEADLESS]: ['0.9.0'] }),
    STUB_COUNT: path.join(TMP, 'case9f-refused-count'),
  });
  assert.equal(f.status, 7, `refused: exit ${f.status}: ${f.stderr}${f.stdout}`);
  assert.match(f.stderr, /refused: ui-bridge-v0\.85\.0 /);
  assert.match(f.stderr, /wrong latest: npm's latest for @qontinui\/ui-bridge-headless is 0\.9\.0/);
});

// ---------------------------------------------------------------- check (Phase 3)

/** Run `check` against an explicit base. */
const check = (root, base) => release(root, ['check', '--base', base]);

function branch(root, name, from) {
  sh(root, 'git', ['checkout', '-q', '-b', name, ...(from ? [from] : [])]);
}

function edit(root, rel, text) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
}

test(
  '10',
  'check, feature arm: a version cell in package.json or the lockfile alone is refused',
  () => {
    const root = makeRepo('case10c', { lock: true });
    const base = gitOut(root, 'rev-parse', 'HEAD');

    branch(root, 'feat');
    const manifest = pkg(root, 'packages/ui-bridge');
    writeJson(path.join(root, 'packages/ui-bridge/package.json'), {
      ...manifest,
      version: '0.85.0',
    });
    edit(root, 'packages/ui-bridge/src/x.ts', 'export const x = 1;\n');
    commitAll(root, 'feat: bump by hand');
    let r = check(root, base);
    assert.equal(r.status, 1, `package.json bump: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(
      r.stderr,
      /a feature PR does not set versions: revert packages\/ui-bridge\/package\.json "version" \(0\.84\.0 -> 0\.85\.0\) and add \.changeset\/feat\.md naming @qontinui\/ui-bridge; a release PR is produced only by "npm run release:apply" on a current main/
    );

    branch(root, 'lock-only', base);
    const lockPath = path.join(root, 'package-lock.json');
    const lock = readJson(lockPath);
    lock.packages['packages/ui-bridge'].version = '0.85.0';
    writeJson(lockPath, lock);
    commitAll(root, 'chore: bump the lockfile by hand');
    r = check(root, base);
    assert.equal(r.status, 1, `lockfile-only bump: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(
      r.stderr,
      /revert package-lock\.json packages\["packages\/ui-bridge"\]\.version \(0\.84\.0 -> 0\.85\.0\) and add \.changeset\/lock-only\.md naming @qontinui\/ui-bridge/
    );

    // With no --base, check fetches origin and measures from merge-base; on
    // main itself the base is HEAD, so it checks nothing.
    const remote = path.join(TMP, 'case10c-origin.git');
    sh(TMP, 'git', ['init', '-q', '--bare', '-b', 'main', remote]);
    sh(root, 'git', ['remote', 'add', 'origin', remote]);
    sh(root, 'git', ['push', '-q', 'origin', `${base}:refs/heads/main`]);
    r = release(root, ['check']);
    assert.equal(r.status, 1, `auto base: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, new RegExp(`release check failed on ${base.slice(0, 12)}\\.\\.`));
    sh(root, 'git', ['checkout', '-q', 'main']);
    r = release(root, ['check']);
    assert.equal(r.status, 0, `on main: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /base is HEAD .*nothing to check/);
  }
);

test('11', 'check, feature arm: a package change needs a fragment naming it; tests do not', () => {
  const root = makeRepo('case11');
  const base = gitOut(root, 'rev-parse', 'HEAD');

  branch(root, 'src-change');
  edit(root, 'packages/ui-bridge/src/x.ts', 'export const x = 1;\n');
  commitAll(root, 'feat: x');
  let r = check(root, base);
  assert.equal(r.status, 1, `no fragment: exit ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(
    r.stderr,
    /@qontinui\/ui-bridge changed \(packages\/ui-bridge\/src\/x\.ts\) but no fragment .* names it: add \.changeset\/src-change\.md with the frontmatter line "@qontinui\/ui-bridge": patch/
  );

  fragment(root, 'src-change.md', [], 'Internal only.');
  r = check(root, base);
  assert.equal(r.status, 0, `empty fragment: exit ${r.status}: ${r.stdout}${r.stderr}`);

  branch(root, 'named', base);
  edit(root, 'packages/ui-bridge/src/x.ts', 'export const x = 1;\n');
  commitAll(root, 'feat: x');
  fragment(root, 'named.md', ['"@qontinui/ui-bridge": minor']);
  assert.equal(check(root, base).status, 0, 'a fragment naming the package was refused');

  branch(root, 'bad-fragment', base);
  fragment(root, 'bad.md', ['"@qontinui/ui-bridge-scene": minor']);
  r = check(root, base);
  assert.equal(r.status, 1, `invalid fragment: exit ${r.status}`);
  assert.match(r.stderr, /\.changeset\/bad\.md:2: .*private/);

  branch(root, 'tests-only', base);
  edit(root, 'packages/ui-bridge/src/x.test.ts', 'test("x", () => {});\n');
  edit(root, 'packages/ui-bridge/src/__tests__/y.ts', 'export {};\n');
  commitAll(root, 'test: x');
  r = check(root, base);
  assert.equal(r.status, 0, `tests only: exit ${r.status}: ${r.stdout}${r.stderr}`);
});

/** A fixture with a pending fragment on main; returns { root, base }. */
function releaseFixture(name) {
  const root = makeRepo(name, { lock: true });
  fragment(root, 'feat.md', [
    '"@qontinui/ui-bridge": minor',
    '"@qontinui/ui-bridge-server": patch',
  ]);
  return { root, base: gitOut(root, 'rev-parse', 'HEAD') };
}

test(
  '12',
  'check, release arm: apply(base) passes; an extra edit or an unconsumed fragment is refused',
  () => {
    const { root, base } = releaseFixture('case12');
    branch(root, 'release');
    apply(root);
    const releaseSha = commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.0');
    let r = check(root, base);
    assert.equal(r.status, 0, `apply(base): exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(
      r.stdout,
      new RegExp(`release check OK .*release \\(${releaseSha.slice(0, 12)}\\)`)
    );

    branch(root, 'release-extra', base);
    apply(root);
    edit(root, 'packages/ui-bridge/src/extra.ts', 'export const extra = 1;\n');
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.0');
    r = check(root, base);
    assert.equal(r.status, 1, `extra edit: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /it differs at packages\/ui-bridge\/src\/extra\.ts/);
    assert.match(r.stderr, /a feature PR does not set versions: revert /);

    // Cut on main, then main gains a second fragment and the release is
    // rebased onto it: the second fragment is left over, so it is refused.
    sh(root, 'git', ['checkout', '-q', 'main']);
    fragment(root, 'late.md', ['"@qontinui/ui-bridge-native": patch']);
    const newBase = gitOut(root, 'rev-parse', 'HEAD');
    branch(root, 'release-rebased');
    sh(root, 'git', ['cherry-pick', releaseSha]);
    r = check(root, newBase);
    assert.equal(r.status, 1, `unconsumed fragment: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /it differs at .*\.changeset\/late\.md/);
  }
);

test('12b', 'check, release arm on a batch: feature, release, feature passes', () => {
  const { root, base } = releaseFixture('case12b');
  branch(root, 'batch');
  edit(root, 'packages/ui-bridge-native/src/n.ts', 'export const n = 1;\n');
  commitAll(root, 'feat: native');
  fragment(root, 'native.md', ['"@qontinui/ui-bridge-native": patch']);
  apply(root);
  const releaseSha = commitAll(root, 'chore(release): batch');
  edit(root, 'packages/ui-bridge-headless/src/h.ts', 'export const h = 1;\n');
  commitAll(root, 'feat: headless');
  fragment(root, 'headless.md', ['"@qontinui/ui-bridge-headless": patch']);
  const r = check(root, base);
  assert.equal(r.status, 0, `batch: exit ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stdout, new RegExp(`release \\(${releaseSha.slice(0, 12)}\\)`));

  // The trailing feature commit still needs its fragment.
  edit(root, 'packages/ui-bridge-headless/src/h2.ts', 'export const h2 = 1;\n');
  sh(root, 'git', ['rm', '-q', '.changeset/headless.md']);
  commitAll(root, 'feat: drop the fragment');
  const bad = check(root, base);
  assert.equal(bad.status, 1, `trailing feature without fragment: exit ${bad.status}`);
  assert.match(bad.stderr, /@qontinui\/ui-bridge-headless changed/);
});

test(
  '11b',
  'check, feature arm: a new publishable package with a fragment naming it passes',
  () => {
    const root = makeRepo('case11b');
    const base = gitOut(root, 'rev-parse', 'HEAD');
    branch(root, 'new-package');
    mkdirSync(path.join(root, 'packages/c'));
    writeJson(path.join(root, 'packages/c/package.json'), {
      name: '@qontinui/c',
      version: '0.1.0',
    });
    edit(root, 'packages/c/src/index.ts', 'export const c = 1;\n');
    commitAll(root, 'feat: add c');
    let r = check(root, base);
    assert.equal(r.status, 1, `no fragment: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /@qontinui\/c changed/);
    assert.doesNotMatch(r.stderr, /does not set versions/);
    fragment(root, 'new-package.md', ['"@qontinui/c": minor']);
    r = check(root, base);
    assert.equal(r.status, 0, `with fragment: exit ${r.status}: ${r.stdout}${r.stderr}`);
  }
);

test(
  '11c',
  'check, feature arm: a modified fragment is validated; a deleted pending one is refused',
  () => {
    const root = makeRepo('case11c');
    fragment(root, 'pending.md', ['"@qontinui/ui-bridge": minor']);
    const base = gitOut(root, 'rev-parse', 'HEAD');

    branch(root, 'modify');
    fragment(root, 'pending.md', ['"@qontinui/ui-bridge": huge']);
    let r = check(root, base);
    assert.equal(r.status, 1, `modified to invalid: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /\.changeset\/pending\.md:2: level "huge"/);

    branch(root, 'delete', base);
    sh(root, 'git', ['rm', '-q', '.changeset/pending.md']);
    commitAll(root, 'chore: drop a fragment');
    r = check(root, base);
    assert.equal(r.status, 1, `deleted: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(
      r.stderr,
      /\.changeset\/pending\.md is a pending fragment deleted outside a release commit/
    );
  }
);

test(
  '11d',
  'check, feature arm: a change only under ui-bridge-python/tests needs no fragment',
  () => {
    const root = makeRepo('case11d');
    const base = gitOut(root, 'rev-parse', 'HEAD');
    branch(root, 'py-tests');
    edit(root, 'packages/ui-bridge-python/tests/test_client.py', 'def test_x():\n    pass\n');
    edit(root, 'packages/ui-bridge-python/tests/conftest.py', '\n');
    commitAll(root, 'test: python');
    const r = check(root, base);
    assert.equal(r.status, 0, `python tests: exit ${r.status}: ${r.stdout}${r.stderr}`);
    // A Python source change still needs one.
    edit(root, 'packages/ui-bridge-python/ui_bridge/extra.py', 'X = 1\n');
    commitAll(root, 'feat: python');
    assert.equal(check(root, base).status, 1, 'a python source change passed with no fragment');
  }
);

test(
  '12c',
  'check, release arm: a release cut on an older main is refused, not judged backwards',
  () => {
    const { root, base } = releaseFixture('case12c');
    branch(root, 'release');
    apply(root);
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.0');
    sh(root, 'git', ['checkout', '-q', 'main']);
    edit(root, 'packages/ui-bridge-native/src/n.ts', 'export const n = 1;\n');
    commitAll(root, 'feat: native');
    const moved = fragment(root, 'native.md', ['"@qontinui/ui-bridge-native": patch']);
    branch(root, 'pr-merge');
    sh(root, 'git', ['merge', '-q', '--no-ff', '-m', 'Merge release into main', 'release']);
    const r = check(root, moved);
    assert.equal(r.status, 1, `stale cut: exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(
      r.stderr,
      new RegExp(
        `the release was cut on ${base.slice(0, 12)}, not on the current base ${moved.slice(0, 12)}; re-run "npm run release:apply" on current main`
      )
    );
  }
);

test('12d', 'check, release arm: a failed worktree add still removes its temp dir', () => {
  const { root, base } = releaseFixture('case12d');
  branch(root, 'release');
  apply(root);
  commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.0');
  // A file where git keeps its worktree registry: `git worktree add` fails.
  writeFileSync(path.join(root, '.git/worktrees'), 'not a directory\n');
  const tmp = path.join(TMP, 'case12d-tmp');
  mkdirSync(tmp);
  const r = release(root, ['check', '--base', base], { TMPDIR: tmp });
  assert.equal(r.status, 2, `worktree add failure: exit ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /git worktree add/);
  assert.deepEqual(readdirSync(tmp), [], 'the temp dir was left behind');
});

test(
  '12e',
  'check, release arm: the PR merge commit of a release passes when main moved docs-only',
  () => {
    const { root } = releaseFixture('case12e');
    branch(root, 'release');
    apply(root);
    commitAll(root, 'chore(release): @qontinui/ui-bridge@0.85.0');
    sh(root, 'git', ['checkout', '-q', 'main']);
    edit(root, 'NOTES.md', 'main moved\n');
    const moved = commitAll(root, 'docs: main moves on');
    branch(root, 'pr-merge');
    sh(root, 'git', ['merge', '-q', '--no-ff', '-m', 'Merge release into main', 'release']);
    const r = check(root, moved);
    assert.equal(r.status, 0, `docs-only move: exit ${r.status}: ${r.stdout}${r.stderr}`);
  }
);

test('10b', 'check: a renamed package directory that also changes its version is refused', () => {
  const root = makeRepo('case10b');
  const base = gitOut(root, 'rev-parse', 'HEAD');
  branch(root, 'rename');
  sh(root, 'git', ['mv', 'packages/ui-bridge-native', 'packages/ui-bridge-native2']);
  const file = path.join(root, 'packages/ui-bridge-native2/package.json');
  writeJson(file, { ...readJson(file), version: '0.18.0' });
  commitAll(root, 'refactor: move native');
  const r = check(root, base);
  assert.equal(r.status, 1, `rename + bump: exit ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(
    r.stderr,
    /revert packages\/ui-bridge-native2\/package\.json "version" \(was packages\/ui-bridge-native\/package\.json "version"\) \(0\.17\.0 -> 0\.18\.0\)/
  );
});

test('11e', 'check, feature arm: renaming a pending fragment is not deleting it', () => {
  const root = makeRepo('case11e');
  fragment(root, 'old-name.md', ['"@qontinui/ui-bridge": minor']);
  const base = gitOut(root, 'rev-parse', 'HEAD');
  branch(root, 'rename-fragment');
  sh(root, 'git', ['mv', '.changeset/old-name.md', '.changeset/new-name.md']);
  commitAll(root, 'chore: rename a fragment');
  let r = check(root, base);
  assert.equal(r.status, 0, `rename: exit ${r.status}: ${r.stdout}${r.stderr}`);
  // A rename that also changes the content is still a deletion.
  writeFileSync(path.join(root, '.changeset/new-name.md'), '---\n---\n\nNothing.\n');
  commitAll(root, 'chore: and empty it');
  r = check(root, base);
  assert.equal(r.status, 1, `rename + edit: exit ${r.status}`);
  assert.match(r.stderr, /\.changeset\/old-name\.md is a pending fragment deleted/);
});

test(
  '13',
  'check through a symlinked scripts directory runs the check, as the direct path does',
  () => {
    // Node resolves the main module's import.meta.url through symlinks while
    // process.argv[1] stays the typed path, so a raw comparison of the two made
    // main() never run: exit 0, no output, a silent false pass for anyone who
    // runs the check by an absolute path through a linked worktree.
    const root = makeRepo('case13');
    const base = gitOut(root, 'rev-parse', 'HEAD');
    branch(root, 'src-change');
    edit(root, 'packages/ui-bridge/src/x.ts', 'export const x = 1;\n');
    commitAll(root, 'feat: x');

    const direct = check(root, base);
    assert.equal(
      direct.status,
      1,
      `direct: exit ${direct.status}: ${direct.stdout}${direct.stderr}`
    );

    const link = path.join(TMP, 'case13-linked-scripts');
    try {
      symlinkSync(HERE, link, 'dir');
    } catch (e) {
      if (['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) {
        console.log(`       (skipped: this platform cannot create a symlink: ${e.code})`);
        return;
      }
      throw e;
    }
    const r = spawnSync(
      process.execPath,
      [path.join(link, 'release.mjs'), 'check', '--base', base],
      { cwd: root, env: ENV, encoding: 'utf8' }
    );
    assert.equal(
      r.status,
      1,
      `linked: exit ${r.status}, stdout ${JSON.stringify(r.stdout)}, stderr ${JSON.stringify(r.stderr)}`
    );
    assert.equal(r.stderr, direct.stderr, 'the linked run must report what the direct run reports');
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

#!/usr/bin/env node
/**
 * The release applier: `.changeset/*.md` fragments in, versions out.
 *
 * A feature PR never writes a package's `"version"`. It adds one uniquely named
 * fragment (format: `.changeset/README.md`), and a release PR — produced only
 * by `npm run release:apply` on a current main — turns every pending fragment
 * into versions, co-release floors, lockfile entries and changelogs at once.
 * The release PR is therefore a pure function of its base, so concurrent
 * feature PRs no longer collide on a shared version line.
 *
 * Usage:
 *   node scripts/release.mjs plan [--json]   print what `apply` would write
 *   node scripts/release.mjs apply           write it, consume the fragments
 *   node scripts/release.mjs tag [--dry-run] [--wait-secs N] [--poll-secs N]
 *                                            tag the landed release commits
 *
 * Exits:
 *   plan / apply   0 ok · 2 a bad fragment, a shallow repository, a file this
 *                  script will not rewrite, or uncommitted changes in a path
 *                  apply writes (nothing is written on any refusal)
 *                  · 3 no fragment pending
 *   tag            0 tagged and read back · 2 a precondition failed (shallow
 *                  repository, git error) · 4 refused (a version not above the
 *                  package's highest existing tag, a conflicting local tag, or
 *                  an untagged version set by a `chore(release):` commit whose
 *                  tree is not apply(parent) and that no later reproducible
 *                  release of that package supersedes; refused per package,
 *                  so other packages are still tagged, then the run exits 4)
 *                  · 5 read-back timed out (UNKNOWN: published or not)
 *                  · 6 nothing to tag
 *
 * `tag` injection points (so its test runs offline against a fixture remote):
 *   RELEASE_REMOTE      the git remote (default `origin`)
 *   RELEASE_BRANCH      the default branch (default `main`)
 *   RELEASE_NPM_VIEW    a command run as `<cmd> <name>@<version> version`
 *                       instead of `npm view`; answered when stdout is <version>
 *   RELEASE_PYPI_VIEW   a command run as `<cmd> <name> <version>` instead of the
 *                       PyPI JSON API; exit 0 means published
 *   RELEASE_WAIT_SECS   the bounded wait per dependency / read-back (default 1200)
 *   RELEASE_POLL_SECS   the poll interval (default 15)
 *
 * Plan: 2026-12-08-ui-bridge-feature-prs-hand-bump-the-package-version-so-concurrent-prs-conflict, Phase 2.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
import { parse as parseToml } from 'smol-toml';

export const CHANGELOG_HEADER =
  '<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->';
const LEVELS = ['patch', 'minor', 'major'];
/** Edges a co-release floor (F2) raises, and that order the tag pushes. */
const RUNTIME_BLOCKS = ['dependencies', 'peerDependencies', 'optionalDependencies'];
/** Every block whose range is rewritten when it excludes a new version. */
const ALL_BLOCKS = [...RUNTIME_BLOCKS, 'devDependencies'];
const PYTHON_DIR = 'packages/ui-bridge-python';
const PYTHON_NAME = 'ui-bridge-python';
const RELEASE_SUBJECT = /^chore\(release\):/;

export class ReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- helpers

function git(root, args, { allowFail = false, input } = {}) {
  const r = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0 && !allowFail) {
    throw new ReleaseError(
      2,
      `git ${args.join(' ')} failed (exit ${r.status}): ${(r.stderr || '').trim()}`
    );
  }
  return allowFail ? r : r.stdout;
}

/** Ordinal string comparison: deterministic across locales, unlike localeCompare. */
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function levelRank(level) {
  return LEVELS.indexOf(level);
}

function maxLevel(a, b) {
  if (!a) return b;
  if (!b) return a;
  return levelRank(a) >= levelRank(b) ? a : b;
}

/** The next version: `semver.inc` resets the lower fields (0.84.3 + minor = 0.85.0). */
export function bump(version, level) {
  return semver.inc(version, level);
}

/** `>=<v> <<next major>>`; the next major of a 0.x version is 1. */
export function wholeBand(version) {
  return `>=${version} <${semver.major(version) + 1}`;
}

/** A dependent's breaking level: narrowing a published peer range drops consumers. */
function breakingLevel(version) {
  return semver.major(version) === 0 ? 'minor' : 'major';
}

/**
 * Read a JSON file that this script will rewrite with
 * `JSON.stringify(v, null, 2) + "\n"`. Every manifest and the lockfile in this
 * repo round-trip byte-identically through that form (checked 2026-12-08), so
 * a file that does not is refused rather than silently reformatted.
 */
function readJsonForRewrite(file) {
  const text = readFileSync(file, 'utf8');
  const json = JSON.parse(text);
  if (`${JSON.stringify(json, null, 2)}\n` !== text) {
    throw new ReleaseError(
      2,
      `${file} does not round-trip through JSON.stringify(v, null, 2) + "\\n", so release.mjs will not rewrite it; reformat it first`
    );
  }
  return json;
}

// ---------------------------------------------------------------- discovery

/** Expand the root `workspaces` entries (`dir/*` and literal paths). */
function workspaceDirs(root) {
  const rootPkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const dirs = [];
  for (const pattern of rootPkg.workspaces || []) {
    if (pattern.endsWith('/*')) {
      const base = pattern.slice(0, -2);
      const abs = path.join(root, base);
      if (!existsSync(abs)) continue;
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(path.join(abs, entry.name, 'package.json'))) {
          dirs.push(`${base}/${entry.name}`);
        }
      }
    } else if (existsSync(path.join(root, pattern, 'package.json'))) {
      dirs.push(pattern);
    }
  }
  return [...new Set(dirs)].sort(cmp);
}

/**
 * Every package the release knows: each npm workspace, plus the Python
 * package. Publishable = a non-private npm workspace under `packages/`, or
 * `ui-bridge-python`.
 */
export function discoverPackages(root) {
  const pkgs = [];
  for (const dir of workspaceDirs(root)) {
    const json = JSON.parse(readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
    pkgs.push({
      name: json.name,
      dir,
      version: json.version,
      private: json.private === true,
      publishable: json.private !== true && dir.startsWith('packages/'),
      python: false,
      json,
    });
  }
  const pyproject = path.join(root, PYTHON_DIR, 'pyproject.toml');
  if (existsSync(pyproject)) {
    const toml = parseToml(readFileSync(pyproject, 'utf8'));
    pkgs.push({
      name: PYTHON_NAME,
      dir: PYTHON_DIR,
      version: toml.project.version,
      private: false,
      publishable: true,
      python: true,
      json: null,
    });
  }
  return pkgs;
}

// ---------------------------------------------------------------- fragments

/** Fragment files, sorted; `README.md` is the format doc, never a fragment. */
export function fragmentFiles(root) {
  const dir = path.join(root, '.changeset');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort(cmp);
}

const FRONTMATTER_LINE = /^\s*(?:"([^"]+)"|'([^']+)'|([^\s:"']+))\s*:\s*(\S+)\s*$/;

/** Parse and validate one fragment; exit 2 names the file and line. */
export function parseFragment(root, file, byName) {
  const rel = `.changeset/${file}`;
  const lines = readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/);
  if (lines[0].trim() !== '---') {
    throw new ReleaseError(2, `${rel}:1: a fragment starts with a "---" frontmatter line`);
  }
  const close = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (close < 0) throw new ReleaseError(2, `${rel}:1: the frontmatter has no closing "---" line`);
  const releases = {};
  for (let i = 1; i < close; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const m = FRONTMATTER_LINE.exec(line);
    if (!m)
      throw new ReleaseError(
        2,
        `${rel}:${i + 1}: expected "<package>": patch|minor|major, got ${JSON.stringify(line)}`
      );
    const name = m[1] ?? m[2] ?? m[3];
    const level = m[4].replace(/^["']|["']$/g, '');
    const pkg = byName.get(name);
    if (!pkg) throw new ReleaseError(2, `${rel}:${i + 1}: unknown package "${name}"`);
    if (!pkg.publishable) {
      throw new ReleaseError(
        2,
        `${rel}:${i + 1}: "${name}" is private and is never released; drop the line`
      );
    }
    if (!semver.valid(pkg.version)) {
      throw new ReleaseError(
        2,
        `${rel}:${i + 1}: "${name}" has version ${JSON.stringify(pkg.version)} in ${pkg.dir}, which is not a valid semver version`
      );
    }
    if (!LEVELS.includes(level)) {
      throw new ReleaseError(
        2,
        `${rel}:${i + 1}: level "${level}" for "${name}" is not one of patch, minor, major`
      );
    }
    releases[name] = maxLevel(releases[name], level);
  }
  const body = lines
    .slice(close + 1)
    .join('\n')
    .trim();
  return { file, releases, body };
}

// ---------------------------------------------------------------- the plan

/**
 * Compute the release from the pending fragments: next versions, co-release
 * floors (F2), out-of-range dependents that join, and range rewrites in every
 * workspace (devDependencies and private workspaces included), to a fixpoint.
 */
export function computePlan(root) {
  const pkgs = discoverPackages(root);
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const files = fragmentFiles(root);
  const fragments = files.map((f) => parseFragment(root, f, byName));

  // name -> { level, why: [] }
  const released = new Map();
  for (const frag of fragments) {
    for (const [name, level] of Object.entries(frag.releases)) {
      const cur = released.get(name) || { level: null, fragments: [], why: [] };
      cur.level = maxLevel(cur.level, level);
      cur.fragments.push(frag.file);
      released.set(name, cur);
    }
  }

  const raise = (name, level, why) => {
    const cur = released.get(name) || { level: null, fragments: [], why: [] };
    const before = cur.level;
    cur.level = maxLevel(cur.level, level);
    if (!cur.why.includes(why)) cur.why.push(why);
    released.set(name, cur);
    return cur.level !== before;
  };

  let rewrites = [];
  for (let changed = true; changed; ) {
    changed = false;
    rewrites = [];
    const next = new Map(
      [...released].map(([name, r]) => [name, bump(byName.get(name).version, r.level)])
    );
    for (const p of pkgs) {
      if (p.python) continue;
      for (const block of ALL_BLOCKS) {
        for (const [dep, range] of Object.entries(p.json[block] || {})) {
          if (!next.has(dep)) continue;
          if (semver.validRange(range) === null) continue; // file:, workspace:, git URLs
          const newVersion = next.get(dep);
          const coRelease = p.publishable && released.has(p.name) && RUNTIME_BLOCKS.includes(block);
          const excludes = !semver.satisfies(newVersion, range);
          if (!coRelease && !excludes) continue;
          const to = wholeBand(newVersion);
          if (to === range) continue;
          rewrites.push({
            dir: p.dir,
            name: p.name,
            block,
            dep,
            from: range,
            to,
            reason: coRelease ? 'co-release' : 'out-of-range',
          });
          if (!p.publishable || block === 'devDependencies') continue;
          if (block === 'peerDependencies') {
            // A raised or out-of-range peer floor narrows a published peer range.
            if (raise(p.name, breakingLevel(p.version), `peer ${dep} -> ${to}`)) changed = true;
          } else if (excludes) {
            if (raise(p.name, 'patch', `${block} ${dep} -> ${to}`)) changed = true;
          }
        }
      }
    }
  }

  const releases = [...released]
    .map(([name, r]) => {
      const p = byName.get(name);
      return {
        name,
        dir: p.dir,
        python: p.python,
        from: p.version,
        to: bump(p.version, r.level),
        level: r.level,
        fragments: [...new Set(r.fragments)].sort(cmp),
        why: r.why,
      };
    })
    .sort((a, b) => cmp(a.dir, b.dir));
  rewrites.sort((a, b) => cmp(a.dir, b.dir) || cmp(a.block, b.block) || cmp(a.dep, b.dep));
  return { fragments, releases, rewrites };
}

function printPlan(plan) {
  console.log(`release plan: ${plan.fragments.length} fragment(s)`);
  if (plan.releases.length === 0) console.log('  no package is released');
  for (const r of plan.releases) {
    const via = r.fragments.length ? r.fragments.join(', ') : 'joined';
    const why = r.why.length ? `; ${r.why.join('; ')}` : '';
    console.log(`  ${r.name}  ${r.from} -> ${r.to}  (${r.level}: ${via}${why})`);
  }
  if (plan.rewrites.length) console.log('range rewrites:');
  for (const w of plan.rewrites) {
    console.log(`  ${w.dir} ${w.block} ${w.dep}: ${w.from} -> ${w.to}  (${w.reason})`);
  }
  const empty = plan.fragments
    .filter((f) => Object.keys(f.releases).length === 0)
    .map((f) => f.file);
  if (empty.length) console.log(`consumed with no release: ${empty.join(', ')}`);
}

// ---------------------------------------------------------------- apply

function assertNotShallow(root) {
  const out = git(root, ['rev-parse', '--is-shallow-repository']).trim();
  if (out === 'true') {
    throw new ReleaseError(
      2,
      'this is a shallow repository, where `git log --diff-filter=A` silently answers the boundary commit; run `git fetch --unshallow` first'
    );
  }
}

/** The 12-character sha of the commit that added a fragment. */
function fragmentSha(root, file) {
  const rel = `.changeset/${file}`;
  const sha = git(root, ['log', '--diff-filter=A', '-1', '--format=%H', '--', rel]).trim();
  if (!sha)
    throw new ReleaseError(
      2,
      `${rel} is not committed, so its changelog entry has no sha; commit it first`
    );
  return sha.slice(0, 12);
}

/** `pyproject.toml` text with its `[project]` version line set; nothing is written. */
function pyprojectWithVersion(file, version) {
  const lines = readFileSync(file, 'utf8').split('\n');
  let inProject = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('[')) inProject = t === '[project]';
    else if (inProject && /^version\s*=\s*"[^"]*"\s*$/.test(t)) {
      lines[i] = lines[i].replace(/"[^"]*"/, `"${version}"`);
      return lines.join('\n');
    }
  }
  throw new ReleaseError(2, `${file}: no [project] version line to rewrite`);
}

function changelogSection(plan, release, shas) {
  const out = [`## ${release.to}`, ''];
  for (const frag of plan.fragments) {
    if (!(release.name in frag.releases)) continue;
    const sha = shas.get(frag.file);
    const [first, ...rest] = (frag.body || '(no description)').split('\n');
    out.push(`- ${first} (${sha})`);
    for (const line of rest) out.push(line.trim() === '' ? '' : `  ${line}`);
  }
  for (const w of plan.rewrites) {
    if (w.dir !== release.dir) continue;
    out.push(`- \`${w.block}\` \`${w.dep}\` is now \`${w.to}\` (${w.reason}).`);
  }
  if (release.fragments.length === 0 && !plan.rewrites.some((w) => w.dir === release.dir)) {
    out.push('- Released to keep its dependencies in range.');
  }
  return `${out.join('\n')}\n`;
}

/** The new `CHANGELOG.md` text: header, the new section, then the older ones. */
function changelogText(root, plan, release, shas) {
  const file = path.join(root, release.dir, 'CHANGELOG.md');
  let rest = '';
  if (existsSync(file)) {
    rest = readFileSync(file, 'utf8');
    if (rest.startsWith(CHANGELOG_HEADER))
      rest = rest.slice(CHANGELOG_HEADER.length).replace(/^\n+/, '');
  }
  const section = changelogSection(plan, release, shas);
  return `${CHANGELOG_HEADER}\n\n${section}${rest ? `\n${rest}` : ''}`;
}

/** Refuse when any path `apply` writes or deletes has uncommitted changes. */
function assertCleanPaths(root, rels) {
  const out = git(root, ['status', '--porcelain', '--untracked-files=all', '--', ...rels]).trim();
  if (out) {
    throw new ReleaseError(
      2,
      `uncommitted changes in paths apply writes, so a rerun could double-bump; commit or discard them first:\n${out}`
    );
  }
}

/**
 * Write the plan into the tree and consume the fragments. Returns the plan.
 * All-or-nothing: every input is read, validated and rendered before the
 * first write, so a refusal leaves the tree exactly as it was.
 */
export function applyRelease(root, { checkClean = true } = {}) {
  assertNotShallow(root);
  const plan = computePlan(root);
  if (plan.fragments.length === 0) throw new ReleaseError(3, 'no fragment pending in .changeset/');

  const writes = new Map(); // repo-relative path -> new text
  const deletes = plan.fragments.map((f) => `.changeset/${f.file}`);

  // Fragment shas first: an uncommitted fragment refuses before anything is read for writing.
  const shas = new Map(plan.fragments.map((f) => [f.file, fragmentSha(root, f.file)]));

  // Manifests: versions and ranges.
  const manifests = new Map();
  const manifest = (dir) => {
    if (!manifests.has(dir))
      manifests.set(dir, readJsonForRewrite(path.join(root, dir, 'package.json')));
    return manifests.get(dir);
  };
  for (const r of plan.releases) {
    if (r.python) {
      const rel = `${r.dir}/pyproject.toml`;
      writes.set(rel, pyprojectWithVersion(path.join(root, rel), r.to));
    } else manifest(r.dir).version = r.to;
  }
  for (const w of plan.rewrites) manifest(w.dir)[w.block][w.dep] = w.to;
  for (const [dir, json] of manifests) {
    writes.set(`${dir}/package.json`, `${JSON.stringify(json, null, 2)}\n`);
  }

  // Lockfile, offline (Phase 1 evidence: byte-identical to npm's own output).
  const lockFile = path.join(root, 'package-lock.json');
  if (existsSync(lockFile) && (plan.releases.length || plan.rewrites.length)) {
    const lock = readJsonForRewrite(lockFile);
    const entries = lock.packages || {};
    for (const r of plan.releases) {
      if (r.python) continue;
      if (!entries[r.dir] || !('version' in entries[r.dir])) {
        throw new ReleaseError(
          2,
          `package-lock.json has no packages["${r.dir}"].version entry to set; run npm install first`
        );
      }
      entries[r.dir].version = r.to;
    }
    for (const w of plan.rewrites) {
      const block = entries[w.dir]?.[w.block];
      if (!block || !(w.dep in block)) {
        throw new ReleaseError(
          2,
          `package-lock.json packages["${w.dir}"].${w.block} has no "${w.dep}" entry, but ${w.dir}/package.json does; run npm install first`
        );
      }
      block[w.dep] = w.to;
    }
    writes.set('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
  }

  for (const r of plan.releases) {
    writes.set(`${r.dir}/CHANGELOG.md`, changelogText(root, plan, r, shas));
  }

  if (checkClean) assertCleanPaths(root, [...writes.keys(), ...deletes]);

  for (const [rel, text] of writes) writeFileSync(path.join(root, rel), text);
  for (const rel of deletes) unlinkSync(path.join(root, rel));
  return plan;
}

// ---------------------------------------------------------------- tag

function sleep(secs) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, secs * 1000);
}

function splitCommand(cmd) {
  return cmd.trim().split(/\s+/);
}

function npmAnswers(name, version) {
  const override = process.env.RELEASE_NPM_VIEW;
  const [cmd, ...pre] = override ? splitCommand(override) : ['npm', 'view'];
  const r = spawnSync(cmd, [...pre, `${name}@${version}`, 'version'], { encoding: 'utf8' });
  return (
    r.status === 0 && r.stdout.trim().split('\n').pop().trim().replace(/^'|'$/g, '') === version
  );
}

async function pypiAnswers(name, version) {
  const override = process.env.RELEASE_PYPI_VIEW;
  if (override) {
    const [cmd, ...pre] = splitCommand(override);
    return spawnSync(cmd, [...pre, name, version], { encoding: 'utf8' }).status === 0;
  }
  try {
    const res = await fetch(`https://pypi.org/pypi/${name}/${version}/json`);
    return res.status === 200;
  } catch {
    return false;
  }
}

async function waitPublished(entry, opts) {
  const deadline = Date.now() + opts.waitSecs * 1000;
  for (;;) {
    const ok = entry.python
      ? await pypiAnswers(entry.name, entry.version)
      : npmAnswers(entry.name, entry.version);
    if (ok) return true;
    if (Date.now() >= deadline) return false;
    sleep(Math.min(opts.pollSecs, Math.max(0, (deadline - Date.now()) / 1000)));
  }
}

/** Does `parent` carry a pending fragment? (Skips worktree checkouts for old commits.) */
function hasFragments(root, commit) {
  const r = git(root, ['ls-tree', '--name-only', `${commit}:.changeset`], { allowFail: true });
  return r.status === 0 && r.stdout.split('\n').some((f) => f.endsWith('.md') && f !== 'README.md');
}

/**
 * Classify a `chore(release):` commit:
 *   { kind: 'none' }                     its parent has no pending fragment, so it
 *                                        is not a release commit of this tool (the
 *                                        pre-cutover hand releases); reported neither way
 *   { kind: 'release', plan }            its tree is `apply(parent)`
 *   { kind: 'unreproducible', parent }   it is not: never tagged
 */
function classifyReleaseCommit(root, commit) {
  const parent = git(root, ['rev-parse', `${commit}^1`], { allowFail: true });
  if (parent.status !== 0) return { kind: 'none' };
  const p = parent.stdout.trim();
  if (!hasFragments(root, p)) return { kind: 'none' };
  const tmp = mkdtempSync(path.join(tmpdir(), 'release-tag-'));
  const wt = path.join(tmp, 'wt');
  git(root, ['worktree', 'add', '--detach', '--quiet', wt, p]);
  try {
    let plan;
    try {
      plan = applyRelease(wt, { checkClean: false }); // a fresh worktree is clean
    } catch (e) {
      if (e instanceof ReleaseError) return { kind: 'unreproducible', parent: p };
      throw e;
    }
    git(wt, ['add', '-A']);
    const tree = git(wt, ['write-tree']).trim();
    const want = git(root, ['rev-parse', `${commit}^{tree}`]).trim();
    return tree === want ? { kind: 'release', plan } : { kind: 'unreproducible', parent: p };
  } finally {
    git(root, ['worktree', 'remove', '--force', wt], { allowFail: true });
    rmSync(tmp, { recursive: true, force: true });
  }
}

function manifestAt(root, commit, dir) {
  const r = git(root, ['show', `${commit}:${dir}/package.json`], { allowFail: true });
  return r.status === 0 ? JSON.parse(r.stdout) : null;
}

function versionAt(root, commit, pkg) {
  if (pkg.python) {
    const r = git(root, ['show', `${commit}:${pkg.dir}/pyproject.toml`], { allowFail: true });
    return r.status === 0 ? parseToml(r.stdout).project.version : null;
  }
  return manifestAt(root, commit, pkg.dir)?.version ?? null;
}

/** Order entries so each package's runtime dependencies are pushed first. */
export function dependencyOrder(entries, depsOf) {
  // An entry is ready once every pending version it may need is out: each
  // runtime dependency's versions from its own release commit or an earlier
  // one (`index` is the release commit's position), and its own package's
  // earlier versions. Readiness is per version,
  // not per name, because one run can carry several versions of a package.
  const pending = [...entries];
  const out = [];
  const blockedBy = (e) =>
    pending.some(
      (p) =>
        p !== e &&
        ((p.name === e.name && p.index < e.index) ||
          (p.name !== e.name && p.index <= e.index && depsOf(e).includes(p.name)))
    );
  while (pending.length) {
    const ready = pending
      .filter((e) => !blockedBy(e))
      .sort((a, b) => a.order - b.order || cmp(a.name, b.name));
    if (ready.length === 0)
      throw new ReleaseError(2, `dependency cycle among ${pending.map((e) => e.name).join(', ')}`);
    const next = ready[0];
    out.push(next);
    pending.splice(pending.indexOf(next), 1);
  }
  return out;
}

export async function tagReleases(root, opts) {
  const remote = process.env.RELEASE_REMOTE || 'origin';
  const branch = process.env.RELEASE_BRANCH || 'main';
  const ref = `refs/remotes/${remote}/${branch}`;
  git(root, ['fetch', '--quiet', remote, `+refs/heads/${branch}:${ref}`]);
  assertNotShallow(root);

  const remoteTags = new Map();
  for (const line of git(root, ['ls-remote', '--tags', remote]).split('\n')) {
    const m = /^([0-9a-f]+)\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line);
    if (m && !m[3]) remoteTags.set(m[2], m[1]);
  }

  const pkgs = discoverPackages(root).filter((p) => p.publishable);
  const tagDir = (dir) => path.basename(dir);

  // Release commits on the first-parent line, oldest first.
  const commits = git(root, ['log', '--first-parent', '--reverse', '--format=%H%x09%s', ref])
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .filter(([, subject]) => RELEASE_SUBJECT.test(subject));
  const produced = new Map(); // tag -> entry
  const unreproducible = []; // { sha, index, sets: [{ tag, dir, version }] }
  let order = 0;
  for (const [index, [sha]] of commits.entries()) {
    const verdict = classifyReleaseCommit(root, sha);
    if (verdict.kind === 'none') continue;
    if (verdict.kind === 'unreproducible') {
      const sets = [];
      for (const p of pkgs) {
        const v = versionAt(root, sha, p);
        if (v && v !== versionAt(root, verdict.parent, p)) {
          sets.push({ tag: `${tagDir(p.dir)}-v${v}`, dir: p.dir, version: v });
        }
      }
      unreproducible.push({ sha, index, sets });
      continue;
    }
    const { plan } = verdict;
    for (const r of plan.releases) {
      const tag = `${tagDir(r.dir)}-v${r.to}`;
      if (!produced.has(tag))
        produced.set(tag, {
          tag,
          name: r.name,
          dir: r.dir,
          python: r.python,
          version: r.to,
          sha,
          index,
          order: order++,
        });
    }
  }

  // An untagged version set by an unreproducible commit is refused for its
  // package only, until a later reproducible release sets that package higher.
  const standing = []; // { tag, dir, sha }
  const superseded = []; // { tag, by }
  for (const u of unreproducible) {
    for (const set of u.sets) {
      if (remoteTags.has(set.tag)) continue;
      const by = [...produced.values()].find(
        (e) => e.dir === set.dir && e.index > u.index && semver.gt(e.version, set.version)
      );
      if (by) superseded.push({ tag: set.tag, by: by.tag });
      else standing.push({ tag: set.tag, dir: set.dir, sha: u.sha });
    }
  }
  const refusedDirs = new Set(standing.map((r) => r.dir));
  const candidates = [...produced.values()].filter((e) => !remoteTags.has(e.tag));

  // A dependent whose runtime range on a refused package excludes every
  // version of it already tagged would fail publish.yml's resolvability gate,
  // so it is held too (and, transitively, its own dependents).
  const byPkgName = new Map(pkgs.map((p) => [p.name, p]));
  const taggedVersions = (dir) => {
    const prefix = `${tagDir(dir)}-v`;
    return [...remoteTags.keys()]
      .filter((t) => t.startsWith(prefix))
      .map((t) => t.slice(prefix.length))
      .filter((v) => semver.valid(v));
  };
  const held = []; // { tag, reason }
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of candidates) {
      if (e.python || refusedDirs.has(e.dir)) continue;
      const json = manifestAt(root, e.sha, e.dir) || {};
      const blocker = RUNTIME_BLOCKS.flatMap((block) =>
        Object.entries(json[block] || {}).map(([dep, range]) => ({ block, dep, range }))
      ).find(({ dep, range }) => {
        const d = byPkgName.get(dep);
        if (!d || !refusedDirs.has(d.dir) || semver.validRange(range) === null) return false;
        return !taggedVersions(d.dir).some((v) => semver.satisfies(v, range));
      });
      if (blocker) {
        held.push({
          tag: e.tag,
          reason: `its ${blocker.block} range "${blocker.range}" on ${blocker.dep} excludes every tagged version of it, and ${blocker.dep} is refused`,
        });
        refusedDirs.add(e.dir);
        grew = true;
      }
    }
  }
  // Older untagged versions of a refused package wait with it.
  for (const e of candidates) {
    if (refusedDirs.has(e.dir) && !held.some((h) => h.tag === e.tag)) {
      held.push({ tag: e.tag, reason: `${e.name} has a standing refusal` });
    }
  }
  const refusing = standing.length > 0 || held.length > 0;
  const toTag = candidates.filter((e) => !refusedDirs.has(e.dir));
  const preCutover = [];
  for (const p of pkgs) {
    const v = versionAt(root, ref, p);
    if (!v) continue;
    const tag = `${tagDir(p.dir)}-v${v}`;
    const setByUnreproducible = unreproducible.some((u) => u.sets.some((x) => x.tag === tag));
    if (!remoteTags.has(tag) && !produced.has(tag) && !setByUnreproducible) preCutover.push(tag);
  }
  for (const t of preCutover)
    console.log(`untagged-pre-cutover  ${t}  (no release commit produced it; left alone)`);
  for (const u of unreproducible) {
    const sets = u.sets.map((x) => x.tag);
    console.log(
      `release-commit-not-reproducible ${u.sha.slice(0, 12)} (tree != apply(parent)); not tagged${sets.length ? `: sets ${sets.join(', ')}` : ''}`
    );
  }
  for (const x of superseded) {
    console.log(`superseded-unreproducible ${x.tag} (superseded by ${x.by})`);
  }
  const reportRefusals = () => {
    for (const r of standing) {
      const name = pkgs.find((p) => p.dir === r.dir)?.name ?? r.dir;
      console.error(
        `refused: ${r.tag} is set only by ${r.sha.slice(0, 12)}, a chore(release) commit that is not apply(parent). Recover: add a .changeset fragment naming "${name}" (a patch is fine) and cut a fresh release with "npm run release:apply" on current main; its reproducible release supersedes ${r.tag}`
      );
    }
    for (const h of held) console.error(`refused: ${h.tag} is held: ${h.reason}`);
  };

  if (toTag.length === 0) {
    if (refusing) {
      reportRefusals();
      return 4;
    }
    console.log('nothing to tag: every version a release commit set already has its tag');
    return 6;
  }

  // Refuse a version not above the package's highest existing tag (npm's `latest` rule).
  for (const e of toTag) {
    const prefix = `${tagDir(e.dir)}-v`;
    const existing = [...remoteTags.keys()]
      .filter((t) => t.startsWith(prefix))
      .map((t) => t.slice(prefix.length))
      .filter((v) => semver.valid(v));
    const highest = existing.sort(semver.rcompare)[0];
    if (highest && !semver.gt(e.version, highest)) {
      console.error(`refused: ${e.tag} is not above the highest existing tag ${prefix}${highest}`);
      return 4;
    }
    const local = git(root, ['rev-parse', '-q', '--verify', `refs/tags/${e.tag}^{commit}`], {
      allowFail: true,
    });
    if (local.status === 0 && local.stdout.trim() !== e.sha) {
      console.error(
        `refused: a local tag ${e.tag} already points at ${local.stdout.trim()}, not ${e.sha}`
      );
      return 4;
    }
  }

  const depsOf = (e) => {
    if (e.python) return [];
    const json = manifestAt(root, e.sha, e.dir) || {};
    return RUNTIME_BLOCKS.flatMap((b) => Object.keys(json[b] || {}));
  };
  const ordered = dependencyOrder(toTag, depsOf);

  if (opts.dryRun) {
    for (const e of ordered) console.log(`would tag  ${e.tag}  at ${e.sha.slice(0, 12)}`);
    reportRefusals();
    return refusing ? 4 : 0;
  }

  // Several untagged versions of one package can be pending at once (two
  // release commits with no `tag` run between them, or older versions held
  // with a refused package). A dependent waits on the version of each
  // dependency placed nearest before it in `ordered`, never on the newest one,
  // which may not have been pushed yet.
  const dependencyOf = (e, dep) => {
    for (let i = ordered.indexOf(e) - 1; i >= 0; i--) {
      if (ordered[i].name === dep) return ordered[i];
    }
    return undefined;
  };
  const pushed = [];
  const reportPushed = () =>
    console.error(
      pushed.length ? `tags already pushed: ${pushed.join(', ')}` : 'no tag was pushed'
    );
  for (const e of ordered) {
    for (const dep of depsOf(e)) {
      const d = dependencyOf(e, dep);
      if (!d) continue;
      if (!(await waitPublished(d, opts))) {
        console.error(
          `timed out: ${d.name}@${d.version} was not answered by the registry within ${opts.waitSecs}s, so ${e.tag} was not pushed (UNKNOWN)`
        );
        reportPushed();
        return 5;
      }
    }
    try {
      git(root, ['tag', '-f', e.tag, e.sha]);
      git(root, ['push', '--quiet', remote, `refs/tags/${e.tag}`]);
    } catch (err) {
      reportPushed();
      throw err;
    }
    pushed.push(e.tag);
    console.log(`pushed  ${e.tag}  at ${e.sha.slice(0, 12)}`);
  }

  const summary = [];
  let unknown = false;
  for (const e of ordered) {
    const ok = await waitPublished(e, opts);
    const where = e.python ? 'PyPI' : 'npm';
    summary.push(
      `${e.tag} at ${e.sha.slice(0, 12)}: ${e.name}@${e.version} ${ok ? `read back on ${where}` : `NOT answered by ${where} within ${opts.waitSecs}s (UNKNOWN)`}`
    );
    if (!ok) unknown = true;
  }
  console.log('\nsummary (paste into the package-publish notification):');
  for (const s of summary) console.log(`  ${s}`);
  for (const t of preCutover) console.log(`  ${t}: untagged-pre-cutover, left alone`);
  for (const x of superseded) console.log(`  ${x.tag}: superseded-unreproducible, by ${x.by}`);
  for (const r of standing) console.log(`  ${r.tag}: REFUSED (unreproducible release commit)`);
  for (const h of held) console.log(`  ${h.tag}: HELD (${h.reason})`);
  reportRefusals();
  // A read-back UNKNOWN outranks a refusal: it is the state that needs a look first.
  return unknown ? 5 : refusing ? 4 : 0;
}

// ---------------------------------------------------------------- main

function numberFlag(args, flag, env, fallback) {
  const i = args.indexOf(flag);
  const raw = i >= 0 ? args[i + 1] : process.env[env];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0)
    throw new ReleaseError(2, `${flag}/${env} must be a non-negative number, got ${raw}`);
  return n;
}

async function main(argv) {
  const [cmd, ...args] = argv;
  const root = process.cwd();
  try {
    if (cmd === 'plan') {
      const plan = computePlan(root);
      if (plan.fragments.length === 0) {
        console.log('no fragment pending in .changeset/');
        return 3;
      }
      if (args.includes('--json')) console.log(JSON.stringify(plan, null, 2));
      else printPlan(plan);
      return 0;
    }
    if (cmd === 'apply') {
      const plan = applyRelease(root);
      printPlan(plan);
      console.log('\napplied; commit it as `chore(release): <name>@<version>, …`');
      return 0;
    }
    if (cmd === 'tag') {
      return await tagReleases(root, {
        dryRun: args.includes('--dry-run'),
        waitSecs: numberFlag(args, '--wait-secs', 'RELEASE_WAIT_SECS', 1200),
        pollSecs: numberFlag(args, '--poll-secs', 'RELEASE_POLL_SECS', 15),
      });
    }
    console.error(
      'usage: node scripts/release.mjs plan [--json] | apply | tag [--dry-run] [--wait-secs N] [--poll-secs N]'
    );
    return 2;
  } catch (e) {
    if (e instanceof ReleaseError) {
      console.error(`release.mjs: ${e.message}`);
      return e.code;
    }
    throw e;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

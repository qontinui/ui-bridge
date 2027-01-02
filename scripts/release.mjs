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
 *   node scripts/release.mjs check [--base <rev>]
 *                                            refuse a change that writes a version
 *                                            cell outside a release commit, or that
 *                                            changes a package no fragment names
 *
 * Exits:
 *   plan / apply   0 ok · 2 a bad fragment, a shallow repository, a file this
 *                  script will not rewrite, or uncommitted changes in a path
 *                  apply writes (nothing is written on any refusal)
 *                  · 3 no fragment pending
 *   tag            0 tagged and read back · 2 a precondition failed (shallow
 *                  repository, git error, npm that cannot be started) · 4
 *                  refused (a version not above the package's highest
 *                  existing tag, a conflicting local tag, or
 *                  an untagged version set by a `chore(release):` commit whose
 *                  tree is not apply(parent) and that no later reproducible
 *                  release of that package supersedes; refused per package,
 *                  so other packages are still tagged, then the run exits 4)
 *                  · 5 read-back timed out (UNKNOWN: published or not), or npm
 *                  could not say whether it holds a package (nothing is pushed).
 *                  A tag whose dependency the registry did not answer is held
 *                  back, with its dependents and its package's later versions;
 *                  the other tags are pushed. Rerun to continue. If that
 *                  dependency version will never publish and no later one is in
 *                  range, push the held tag by hand: its publish fails at the
 *                  gate, and the rerun goes on to the next version. A tag is
 *                  held the same way while npm does not answer its package's
 *                  previous version: each publish sets `latest`, so they must
 *                  finish in order. Before a rerun, check that version's
 *                  publish.yml run: the rerun waits for it once more, then
 *                  pushes the next version anyway, and npm then refuses the
 *                  older one unless it was already uploaded. Also 5 when
 *                  `latest` could not be checked, or may still move to a
 *                  version overtaken that way: a rerun does not check it
 *                  again once every tag is pushed, so run the `npm view`
 *                  command the summary prints. Only the package's highest
 *                  earlier tag is asked about, so a later release does not
 *                  report an older version still unanswered
 *                  · 6 nothing to tag
 *                  · 7 npm's `latest` is below the highest version this run
 *                  pushed for a package: stderr names both and the repair
 *                  A package npm has never held is reported as
 *                  `first-publish-pending` and not tagged: OIDC publishing
 *                  cannot create a name, so its tag would only burn the version.
 *                  See publish.yml's first-publish job. By itself it does not
 *                  change the exit code; a dependent held for it exits 4.
 *   check          0 ok (or nothing to check) · 1 refused · 2 a precondition
 *                  failed (a git error, a shallow repository it could not deepen)
 *
 * `tag` injection points (so its test runs offline against a fixture remote):
 *   RELEASE_REMOTE      the git remote (default `origin`; `check` reads it too)
 *   RELEASE_BRANCH      the default branch (default `main`; `check` reads it too)
 *   RELEASE_NPM_VIEW    a command run as `<cmd> <name>@<version> version`
 *                       instead of `npm view`; answered when stdout is <version>.
 *                       Also run as `<cmd> <name> name`: exit 0 means npm holds
 *                       the name, an E404 in the output that it never has.
 *                       Also run as `<cmd> <name> dist-tags.latest`: the version
 *                       npm's `latest` names, on stdout
 *   RELEASE_PYPI_VIEW   a command run as `<cmd> <name> <version>` instead of the
 *                       PyPI JSON API; exit 0 means published
 *   RELEASE_WAIT_SECS   the bounded wait per dependency / read-back (default 3600:
 *                       publish.yml's run plus npm's own processing of the
 *                       upload can take over 20 minutes). The wait for `latest`
 *                       to follow is this long too, but at most 300
 *   RELEASE_POLL_SECS   the poll interval (default 15)
 *
 * `check` resolves its own base (see resolveBase); `--base <rev>` overrides it.
 *
 * Plan: 2026-12-08-ui-bridge-feature-prs-hand-bump-the-package-version-so-concurrent-prs-conflict, Phases 2-3.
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
import semver from 'semver';
import { parse as parseToml } from 'smol-toml';
import { isEntry } from './lib/is-entry.mjs';
import { npmCommand } from './lib/npm-command.mjs';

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

/**
 * A read-only view of one tree: the working tree (`rev` undefined), or a
 * commit's tree read through git. `read(rel)` is the file's text or null;
 * `dirs(rel)` the names of the directories directly under `rel`.
 */
function treeReader(root, rev) {
  if (rev === undefined) {
    return {
      read: (rel) => {
        const abs = path.join(root, rel);
        return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
      },
      dirs: (rel) => {
        const abs = path.join(root, rel);
        if (!existsSync(abs)) return [];
        return readdirSync(abs, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name);
      },
    };
  }
  return {
    read: (rel) => {
      const r = git(root, ['show', `${rev}:${rel}`], { allowFail: true });
      return r.status === 0 ? r.stdout : null;
    },
    dirs: (rel) =>
      git(root, ['ls-tree', '-d', '--name-only', rev, '--', `${rel}/`])
        .split('\n')
        .filter(Boolean)
        .map((d) => path.posix.basename(d)),
  };
}

/** Expand the root `workspaces` entries (`dir/*` and literal paths). */
function workspaceDirs(tree) {
  const rootPkg = JSON.parse(tree.read('package.json'));
  const dirs = [];
  for (const pattern of rootPkg.workspaces || []) {
    if (pattern.endsWith('/*')) {
      const base = pattern.slice(0, -2);
      for (const name of tree.dirs(base)) {
        if (tree.read(`${base}/${name}/package.json`) !== null) dirs.push(`${base}/${name}`);
      }
    } else if (tree.read(`${pattern}/package.json`) !== null) {
      dirs.push(pattern);
    }
  }
  return [...new Set(dirs)].sort(cmp);
}

/**
 * Every package the release knows: each npm workspace, plus the Python
 * package. Publishable = a non-private npm workspace under `packages/`, or
 * `ui-bridge-python`. `rev` reads a commit's tree instead of the working tree.
 */
export function discoverPackages(root, rev) {
  const tree = treeReader(root, rev);
  const pkgs = [];
  for (const dir of workspaceDirs(tree)) {
    const json = JSON.parse(tree.read(`${dir}/package.json`));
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
  const pyproject = tree.read(`${PYTHON_DIR}/pyproject.toml`);
  if (pyproject !== null) {
    const toml = parseToml(pyproject);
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
  return parseFragmentText(rel, readFileSync(path.join(root, rel), 'utf8'), byName);
}

/** Parse and validate a fragment's text; `rel` names it in every refusal. */
export function parseFragmentText(rel, text, byName) {
  const file = path.posix.basename(rel);
  const lines = text.split(/\r?\n/);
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

// Markdown blocks a sha must not be appended to: a fence (a backtick fence has no
// backtick after it, which is what tells it from inline code), a pipe-led table,
// a quote, a heading, a rule and an HTML block (any line that opens with a tag;
// `<https://…>` is an autolink, not a tag).
const BLOCKS = String.raw`\x60\x60\x60[^\x60]*$|~~~|\||>|#{1,6}(\s|$)|(\*\s*){3,}$|(_\s*){3,}$|<(!|\?|\/?[a-zA-Z][a-zA-Z0-9-]*(\s|\/?>|$))`;
/** What a body may open with: any list item, or one of the blocks. */
const OPENS_BLOCK = new RegExp(String.raw`^([-*+] |\d+[.)] |(-\s*){3,}$|${BLOCKS})`);
// Only what Markdown lets interrupt a paragraph ends one: a number other than 1
// does not. A `---` or `===` line makes the text above it a heading.
const ENDS_PARAGRAPH = new RegExp(String.raw`^\s*($|[-*+] |1[.)] |(-+|=+)\s*$|${BLOCKS})`);
/** A table's `--|--` row: it makes the line above it the header, pipes or not. */
const TABLE_RULE = /^\s*(?=.*\|)\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** How many lines the opening paragraph has; 0 when the body opens with a block. */
function openingEnd(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && TABLE_RULE.test(lines[i])) return i - 1;
    if ((i === 0 ? OPENS_BLOCK : ENDS_PARAGRAPH).test(lines[i])) return i;
  }
  return lines.length;
}

function changelogSection(plan, release, shas) {
  const out = [`## ${release.to}`, ''];
  for (const frag of plan.fragments) {
    if (!(release.name in frag.releases)) continue;
    const sha = shas.get(frag.file);
    // The sha closes the opening paragraph, which may wrap over several lines.
    // A body that opens with a block has none, and takes the sha on its own line.
    const lines = (frag.body || '(no description)').split('\n');
    const end = openingEnd(lines);
    if (end === 0) lines.unshift(`(${sha})`, '');
    else lines[end - 1] += ` (${sha})`;
    const [first, ...rest] = lines;
    out.push(`- ${first}`);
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

function npmView(...args) {
  const override = process.env.RELEASE_NPM_VIEW;
  const [cmd, ...pre] = override ? splitCommand(override) : [...npmCommand(), 'view'];
  // `npm run --silent` hands its loglevel down, and a silent npm prints no E404:
  // a name npm has never held would then read as UNKNOWN. npm reads the variable
  // in any case, and Windows keeps one spelling of it, so drop them all first.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'npm_config_loglevel')
  );
  env.npm_config_loglevel = 'error';
  const r = spawnSync(cmd, [...pre, ...args], { encoding: 'utf8', env });
  // Not an unanswered version: waiting on it could never end any other way.
  if (r.error) throw new ReleaseError(2, `cannot run ${cmd}: ${r.error.message}`);
  return r;
}

/** The one value a successful `npm view <spec> <field>` printed. */
function printedValue(r) {
  return r.stdout.trim().split('\n').pop().trim().replace(/^'|'$/g, '');
}

function npmAnswers(name, version) {
  const r = npmView(`${name}@${version}`, 'version');
  return r.status === 0 && printedValue(r) === version;
}

/** The version npm's `latest` names for `name`, or null (UNKNOWN). */
function npmLatest(name) {
  const r = npmView(name, 'dist-tags.latest');
  return r.status === 0 ? semver.valid(printedValue(r)) : null;
}

/** Does npm hold any version of `name`? true, false (E404), or null (UNKNOWN). */
function npmHoldsName(name) {
  const r = npmView(name, 'name');
  if (r.status === 0) return true;
  return /\bE404\b/.test(`${r.stdout}${r.stderr}`) ? false : null;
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

/** Wait until the registry answers any one of `versions` of `entry`'s package. */
async function waitPublished(entry, opts, versions = [entry.version]) {
  const deadline = Date.now() + opts.waitSecs * 1000;
  for (;;) {
    for (const version of versions) {
      const ok = entry.python
        ? await pypiAnswers(entry.name, version)
        : npmAnswers(entry.name, version);
      if (ok) return true;
    }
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
  try {
    git(root, ['worktree', 'add', '--detach', '--quiet', wt, p]);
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

/** How long `latest` may lag a version npm already answers before it is wrong. */
const LATEST_WAIT_SECS = 300;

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
  const untagged = [...produced.values()].filter((e) => !remoteTags.has(e.tag));

  // A name npm has never held cannot be published by a version tag (npm admits
  // a trusted publisher only for an existing package), so its versions wait for
  // publish.yml's first-publish job, and so does a dependent that needs them.
  const byPkgName = new Map(pkgs.map((p) => [p.name, p]));
  const runtimeDepsOf = (e) => {
    const json = e.python ? {} : manifestAt(root, e.sha, e.dir) || {};
    return RUNTIME_BLOCKS.flatMap((block) =>
      Object.entries(json[block] || {}).map(([dep, range]) => ({ block, dep, range }))
    );
  };
  const neverPublished = new Set();
  const npmNames = untagged
    .filter((e) => !e.python)
    .flatMap((e) => [
      e.name,
      ...runtimeDepsOf(e)
        .map(({ dep }) => dep)
        .filter((dep) => byPkgName.has(dep)),
    ]);
  for (const name of new Set(npmNames)) {
    const holds = npmHoldsName(name);
    if (holds === null) {
      console.error(`npm did not say whether it holds ${name} (UNKNOWN); no tag was pushed`);
      return 5;
    }
    if (!holds) neverPublished.add(name);
  }
  const firstPublish = untagged.filter((e) => neverPublished.has(e.name));
  for (const e of firstPublish) refusedDirs.add(e.dir);
  // A past release commit may name a package this checkout no longer has.
  for (const name of neverPublished) {
    const p = byPkgName.get(name);
    if (p) refusedDirs.add(p.dir);
  }
  const candidates = untagged.filter((e) => !neverPublished.has(e.name));

  // A dependent whose runtime range on a refused package excludes every
  // version of it already tagged would fail publish.yml's resolvability gate,
  // so it is held too (and, transitively, its own dependents).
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
      const blocker = runtimeDepsOf(e).find(({ dep, range }) => {
        // A tag proves nothing about a name npm has never held.
        if (neverPublished.has(dep)) return true;
        const d = byPkgName.get(dep);
        if (!d || !refusedDirs.has(d.dir) || semver.validRange(range) === null) return false;
        return !taggedVersions(d.dir).some((v) => semver.satisfies(v, range));
      });
      if (blocker) {
        held.push({
          tag: e.tag,
          reason: neverPublished.has(blocker.dep)
            ? `its ${blocker.block} name ${blocker.dep}, which is not on npm yet`
            : `its ${blocker.block} range "${blocker.range}" on ${blocker.dep} excludes every tagged version of it, and ${blocker.dep} is refused`,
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
  for (const e of firstPublish) {
    console.log(
      `first-publish-pending  ${e.tag}  (npm has never held ${e.name}; not tagged, bootstrap it through publish.yml's first-publish job)`
    );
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
    console.log(
      firstPublish.length
        ? 'nothing to tag: every other version a release commit set already has its tag'
        : 'nothing to tag: every version a release commit set already has its tag'
    );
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

  const depsOf = (e) => runtimeDepsOf(e).map(({ dep }) => dep);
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
  // A wait that timed out once is asked again, but never waited on again.
  const timedOut = new Set();
  // Any failure once tags may be out still names the ones that are.
  const waitOrReport = async (e, versions = [e.version]) => {
    const what = `${e.name}@${versions.join(' or ')}`;
    const keys = versions.map((v) => `${e.name}@${v}`);
    const waitSecs = keys.every((k) => timedOut.has(k)) ? 0 : opts.waitSecs;
    if (waitSecs > 0) console.log(`waiting for ${what} on the registry (up to ${waitSecs}s)`);
    try {
      const ok = await waitPublished(e, { ...opts, waitSecs }, versions);
      if (!ok) for (const k of keys) timedOut.add(k);
      return ok;
    } catch (err) {
      reportPushed();
      throw err;
    }
  };
  // Entries not pushed because the registry did not answer a dependency, or the
  // version of the same package pushed before it. Only they, their dependents
  // and later versions of the same package are held back: the rest still goes
  // out, which is how a newer release of a dependency whose publish failed for
  // good gets tagged.
  const stalled = new Set();
  const stall = (e, why) => {
    stalled.add(e);
    console.error(`${why}, so ${e.tag} was not pushed (UNKNOWN)`);
  };
  // npm package -> the tagged version npm never answered before a newer one was
  // pushed. Should it still publish, it takes `latest` from the newer one.
  const overtaken = new Map();
  /** Why `e` cannot be pushed yet, or null once npm is ready for it. */
  const unmetDependency = async (e) => {
    // Tagging a later version first would put this one below the highest tag.
    const earlier = [...stalled].find((x) => x.dir === e.dir);
    if (earlier) return `held: ${earlier.tag} was not pushed`;
    // Every tag starts its own publish run, and every `npm publish` moves
    // `latest` to its version, whichever finishes last. So a version goes out
    // only once npm answers the one before it. (PyPI orders versions itself.)
    const previous = e.python ? undefined : dependencyOf(e, e.name);
    if (previous && !(await waitOrReport(previous))) {
      return `timed out: ${e.name}@${previous.version}, its previous version, was not answered by npm within ${opts.waitSecs}s (check its publish.yml run)`;
    }
    for (const { dep, range } of runtimeDepsOf(e)) {
      const d = dependencyOf(e, dep);
      if (d && stalled.has(d)) return `held: ${d.tag} was not pushed`;
      // A dependency an earlier run tagged may still be unpublished (that run
      // can have timed out waiting for it), and publish.yml's resolvability
      // gate refuses a dependent whose range npm cannot satisfy. Any tagged
      // version in the range will do: one of them may never have published.
      const p = byPkgName.get(dep);
      let versions = [];
      if (d) versions = [d.version];
      else if (p && semver.validRange(range) !== null)
        versions = taggedVersions(p.dir)
          .filter((v) => semver.satisfies(v, range))
          .sort(semver.rcompare);
      if (versions.length === 0) continue;
      if (!(await waitOrReport(d ?? { name: dep, python: p.python }, versions))) {
        return `timed out: ${dep}@${versions.join(' or ')} was not answered by the registry within ${opts.waitSecs}s (check its publish.yml run)`;
      }
    }
    // The previous version may be one an earlier run tagged. It may also never
    // publish, and only a newer version repairs that, so this wait never holds
    // `e` back. Last, so that an entry held above does not wait here.
    if (!e.python && !previous) {
      const version = taggedVersions(e.dir).sort(semver.rcompare)[0];
      if (version && !(await waitOrReport({ name: e.name, python: false }, [version]))) {
        overtaken.set(e.name, version);
        console.error(
          `${e.name}@${version}, tagged by an earlier run, was not answered by npm within ${opts.waitSecs}s; pushing ${e.tag} anyway, since ${version} may never publish (npm refuses it once ${e.version} is there, unless it was already uploaded)`
        );
      }
    }
    return null;
  };
  for (const e of ordered) {
    const why = await unmetDependency(e);
    if (why) {
      stall(e, why);
      continue;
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
  if (stalled.size > 0) reportPushed();

  const summary = [];
  let unknown = stalled.size > 0;
  const newest = new Map(); // npm package -> { version, ok } of its highest pushed version
  for (const e of ordered) {
    if (stalled.has(e)) {
      summary.push(`${e.tag}: NOT PUSHED, held back (see above; rerun release:tag)`);
      continue;
    }
    const ok = await waitOrReport(e);
    const where = e.python ? 'PyPI' : 'npm';
    summary.push(
      `${e.tag} at ${e.sha.slice(0, 12)}: ${e.name}@${e.version} ${ok ? `read back on ${where}` : `NOT answered by ${where} within ${opts.waitSecs}s (UNKNOWN)`}`
    );
    if (!ok) unknown = true;
    if (!e.python && !(newest.has(e.name) && semver.gt(newest.get(e.name).version, e.version)))
      newest.set(e.name, { version: e.version, ok });
  }

  // Installs follow `latest`, so a pushed version is not released until it is there.
  const wrongLatest = []; // { name, version, latest }
  const checkLatest = (name, { version, ok }) => {
    const unsure = (state) => {
      unknown = true;
      return `${name} latest: ${state}; expected ${version}, check it with "npm view ${name} dist-tags.latest" (a rerun does not check it again once every tag is pushed)`;
    };
    if (!ok) return unsure(`not checked, npm did not answer ${version}`);
    // Ask before reading `latest`: if it has published by now, that read is final.
    const older = overtaken.get(name);
    const mayMove = older !== undefined && !npmAnswers(name, older);
    const deadline = Date.now() + Math.min(LATEST_WAIT_SECS, opts.waitSecs) * 1000;
    let latest = npmLatest(name);
    while ((latest === null || semver.lt(latest, version)) && Date.now() < deadline) {
      sleep(Math.min(opts.pollSecs, Math.max(0, (deadline - Date.now()) / 1000)));
      latest = npmLatest(name);
    }
    if (latest !== null && semver.lt(latest, version)) {
      wrongLatest.push({ name, version, latest });
      return `${name} latest: WRONG, it is ${latest} and must be ${version} (see below)`;
    }
    if (mayMove) {
      return unsure(
        `UNKNOWN, ${older} may still publish and take it (now ${latest ?? 'unanswered'}; check the publish.yml run of ${older})`
      );
    }
    if (latest === null) return unsure('UNKNOWN, npm did not answer');
    return `${name} latest: ${latest}`;
  };
  try {
    for (const [name, top] of newest) summary.push(checkLatest(name, top));
  } catch (err) {
    reportPushed();
    throw err;
  }
  console.log('\nsummary (paste into the package-publish notification):');
  for (const s of summary) console.log(`  ${s}`);
  for (const t of preCutover) console.log(`  ${t}: untagged-pre-cutover, left alone`);
  for (const e of firstPublish) console.log(`  ${e.tag}: first-publish-pending, not tagged`);
  for (const x of superseded) console.log(`  ${x.tag}: superseded-unreproducible, by ${x.by}`);
  for (const r of standing) console.log(`  ${r.tag}: REFUSED (unreproducible release commit)`);
  for (const h of held) console.log(`  ${h.tag}: HELD (${h.reason})`);
  reportRefusals();
  for (const { name, version, latest } of wrongLatest) {
    console.error(
      `wrong latest: npm's latest for ${name} is ${latest}, below ${version}, which this run published. Recover: add a .changeset fragment naming "${name}" (a patch is enough), cut a release with "npm run release:apply" on current main, and tag it once it lands; its publish moves latest`
    );
  }
  // A wrong `latest` is what users install now, and a read-back UNKNOWN outranks
  // a refusal: it is the state that needs a look first.
  return wrongLatest.length > 0 ? 7 : unknown ? 5 : refusing ? 4 : 0;
}

// ---------------------------------------------------------------- check

// A test file, which never needs a fragment: `**/*.test.*`, `**/*.spec.*`,
// `**/__tests__/**` and `**/__snapshots__/**`, plus the Python package's
// conventions, `**/tests/**` and `**/test_*.py`.
export function isTestPath(rel) {
  const parts = rel.split('/');
  const dirs = parts.slice(0, -1);
  if (dirs.some((d) => d === '__tests__' || d === '__snapshots__' || d === 'tests')) return true;
  const file = parts[parts.length - 1];
  return /\.(test|spec)\./.test(file) || /^test_.*\.py$/.test(file);
}

/**
 * The version cells at `rev`: `"version"` in every publishable `package.json`,
 * the lockfile's `packages["packages/<dir>"].version` for each, and
 * `ui-bridge-python`'s `pyproject.toml` version. Keyed by package name and
 * cell kind, so a directory rename pairs with itself:
 * key -> { label, name, value }.
 */
export function versionCells(root, rev) {
  const cells = new Map();
  const pkgs = discoverPackages(root, rev).filter((p) => p.publishable);
  const lockText = treeReader(root, rev).read('package-lock.json');
  const lock = lockText === null ? null : JSON.parse(lockText);
  for (const p of pkgs) {
    const set = (kind, label, value) =>
      cells.set(`${p.name}\0${kind}`, { label, name: p.name, value });
    if (p.python) {
      set('pyproject', `${p.dir}/pyproject.toml version`, p.version);
      continue;
    }
    set('manifest', `${p.dir}/package.json "version"`, p.version);
    const entry = lock?.packages?.[p.dir];
    if (entry && 'version' in entry) {
      set('lock', `package-lock.json packages["${p.dir}"].version`, entry.version);
    }
  }
  return cells;
}

/**
 * The cells whose value differs between two revisions: [{ label, name, from, to }].
 * Cells pair by package name, so a renamed directory whose version also
 * changed is a change. A cell present on one side only (a package added,
 * deleted, or made publishable by dropping `"private": true`) is not a version
 * write: the feature arm then asks for a fragment naming the package's files.
 */
function changedCells(root, from, to) {
  const a = versionCells(root, from);
  const b = versionCells(root, to);
  const out = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key);
    const y = b.get(key);
    if (!x || !y || x.value === y.value) continue;
    const label = x.label === y.label ? y.label : `${y.label} (was ${x.label})`;
    out.push({ label, name: y.name, from: x.value, to: y.value });
  }
  return out.sort((l, r) => cmp(l.label, r.label));
}

/** Could this diff touch a cell? A cheap path filter before any manifest is parsed. */
function touchesCellFile(rel) {
  return (
    rel === 'package-lock.json' ||
    /^packages\/[^/]+\/package\.json$/.test(rel) ||
    rel === `${PYTHON_DIR}/pyproject.toml`
  );
}

function diffNames(root, from, to, extra = []) {
  return git(root, ['diff', '--name-only', '--no-renames', ...extra, from, to, '--'])
    .split('\n')
    .filter(Boolean);
}

/** A fragment name to suggest: the branch name, else a placeholder. */
function suggestedFragmentName(root) {
  const r = git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true });
  const branch = r.status === 0 ? r.stdout.trim() : '';
  const slug = branch
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return slug && slug !== 'main' ? slug : '<topic>';
}

function versionRefusal(root, cells) {
  const labels = cells.map((c) => `${c.label} (${c.from ?? 'absent'} -> ${c.to ?? 'absent'})`);
  const names = [...new Set(cells.map((c) => c.name))].join(', ');
  return `a feature PR does not set versions: revert ${labels.join(', ')} and add .changeset/${suggestedFragmentName(root)}.md naming ${names}; a release PR is produced only by "npm run release:apply" on a current main`;
}

/**
 * The feature arm over `from..to`: every fragment added or modified
 * validates, no pending fragment is deleted, and every publishable package
 * with a changed non-test file is named by an added or modified fragment,
 * unless one has an empty frontmatter.
 */
function featureFailures(root, from, to) {
  if (from === to) return [];
  const failures = [];
  const pkgsTo = discoverPackages(root, to);
  const byName = new Map(pkgsTo.map((p) => [p.name, p]));
  const isFragment = (f) => /^\.changeset\/[^/]+\.md$/.test(f) && f !== '.changeset/README.md';
  // Only a release commit consumes a pending fragment. A rename (a deleted
  // fragment whose exact content another added fragment carries) is not one.
  const blob = (rev, rel) => git(root, ['rev-parse', `${rev}:${rel}`]).trim();
  const addedBlobs = new Set(
    diffNames(root, from, to, ['--diff-filter=A'])
      .filter(isFragment)
      .map((rel) => blob(to, rel))
  );
  for (const rel of diffNames(root, from, to, ['--diff-filter=D']).filter(isFragment)) {
    if (addedBlobs.has(blob(from, rel))) continue;
    failures.push(
      `${rel} is a pending fragment deleted outside a release commit; restore it (only "npm run release:apply" consumes a fragment)`
    );
  }
  // Added or modified fragments are validated, and either may name a package.
  const touched = diffNames(root, from, to, ['--diff-filter=AM']).filter(isFragment);
  const named = new Set();
  let empty = false;
  for (const rel of touched) {
    try {
      const frag = parseFragmentText(rel, git(root, ['show', `${to}:${rel}`]), byName);
      const names = Object.keys(frag.releases);
      if (names.length === 0) empty = true;
      for (const n of names) named.add(n);
    } catch (e) {
      if (!(e instanceof ReleaseError)) throw e;
      failures.push(e.message);
    }
  }
  if (empty) return failures;

  const publishable = new Map();
  for (const p of [...discoverPackages(root, from), ...pkgsTo]) {
    if (p.publishable) publishable.set(p.dir, p.name);
  }
  const changed = diffNames(root, from, to);
  const suggest = suggestedFragmentName(root);
  for (const [dir, name] of [...publishable].sort(([a], [b]) => cmp(a, b))) {
    if (named.has(name)) continue;
    const files = changed.filter((f) => f.startsWith(`${dir}/`) && !isTestPath(f));
    if (files.length === 0) continue;
    const shown = files.slice(0, 3).join(', ') + (files.length > 3 ? `, … (${files.length})` : '');
    failures.push(
      `${name} changed (${shown}) but no fragment added in ${from.slice(0, 12)}..${to.slice(0, 12)} names it: add .changeset/${suggest}.md with the frontmatter line "${name}": patch (or minor, major), or a fragment with an empty frontmatter if the change needs no release`
    );
  }
  return failures;
}

/**
 * The release arm: is `commit` exactly `apply(base)`, at every path, where
 * `base` is the commit's own parent? Measured from the parent rather than
 * the PR's merge-base, a release batched with other PRs (coord's
 * merge-candidate-batch/ and -spec/ refs) checks exactly as it does alone.
 * Returns null when it is, else the reason it is not.
 */
function releaseMismatch(root, commit, base) {
  const parent = git(root, ['rev-parse', `${base}^{commit}`], { allowFail: true });
  if (parent.status !== 0) return `${commit.slice(0, 12)} has no parent to apply`;
  const p = parent.stdout.trim();
  const tmp = mkdtempSync(path.join(tmpdir(), 'release-check-'));
  const wt = path.join(tmp, 'wt');
  try {
    git(root, ['worktree', 'add', '--detach', '--quiet', wt, p]);
    try {
      applyRelease(wt, { checkClean: false }); // a fresh worktree is clean
    } catch (e) {
      if (!(e instanceof ReleaseError)) throw e;
      return `apply on its parent ${p.slice(0, 12)} refused: ${e.message}`;
    }
    git(wt, ['add', '-A']);
    const tree = git(wt, ['write-tree']).trim();
    const differ = diffNames(root, tree, `${commit}^{tree}`);
    if (differ.length === 0) return null;
    return `its tree is not apply(${p.slice(0, 12)}); it differs at ${differ.join(', ')}`;
  } finally {
    git(root, ['worktree', 'remove', '--force', wt], { allowFail: true });
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The base `check` measures from, with no env: fetch the default branch
 * (unshallowing a shallow repository); HEAD itself when HEAD is already on
 * it (a push to main checks nothing); HEAD^1 when HEAD is GitHub's PR merge
 * commit (two parents, the first on main); else `merge-base HEAD origin/main`.
 */
export function resolveBase(root) {
  const remote = process.env.RELEASE_REMOTE || 'origin';
  const branch = process.env.RELEASE_BRANCH || 'main';
  const ref = `refs/remotes/${remote}/${branch}`;
  const shallow = git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
  git(root, [
    'fetch',
    '--quiet',
    '--no-tags',
    ...(shallow ? ['--unshallow'] : []),
    remote,
    `+refs/heads/${branch}:${ref}`,
  ]);
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  const onMain = (rev) =>
    git(root, ['merge-base', '--is-ancestor', rev, ref], { allowFail: true }).status === 0;
  if (onMain(head)) return head;
  const parents = git(root, ['rev-list', '--parents', '-n', '1', head]).trim().split(' ').slice(1);
  if (parents.length === 2 && onMain(parents[0])) return parents[0];
  return git(root, ['merge-base', head, ref]).trim();
}

/**
 * `check`: refuse a change that writes a version cell unless it is one
 * release commit equal to `apply` of its own parent, and refuse a change to
 * a publishable package that no added fragment names. Returns the exit code:
 * 0 ok, 1 refused, 2 a precondition failed.
 */
export function checkRelease(root, { base } = {}) {
  const from = git(root, ['rev-parse', `${base ?? resolveBase(root)}^{commit}`]).trim();
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (from === head) {
    console.log(`release check: base is HEAD (${head.slice(0, 12)}); nothing to check`);
    return 0;
  }
  assertNotShallow(root);

  const failures = [];
  const net = changedCells(root, from, head);
  let arm;
  if (net.length === 0) {
    arm = 'feature';
    failures.push(...featureFailures(root, from, head));
  } else {
    const commits = git(root, ['rev-list', '--no-merges', '--reverse', `${from}..${head}`])
      .split('\n')
      .filter(Boolean);
    const cellCommits = commits.filter(
      (c) =>
        diffNames(root, `${c}^1`, c).some(touchesCellFile) &&
        changedCells(root, `${c}^1`, c).length > 0
    );
    if (cellCommits.length !== 1) {
      arm = 'release';
      failures.push(
        `${cellCommits.length} commits in ${from.slice(0, 12)}..${head.slice(0, 12)} change a version cell (${cellCommits.map((c) => c.slice(0, 12)).join(', ')}); a release is exactly one commit`
      );
      failures.push(versionRefusal(root, net));
    } else {
      const [release] = cellCommits;
      arm = `release (${release.slice(0, 12)})`;
      const why = releaseMismatch(root, release, `${release}^1`);
      if (why) {
        failures.push(`${release.slice(0, 12)} changes a version cell, but ${why}`);
        failures.push(versionRefusal(root, changedCells(root, `${release}^1`, release)));
      }
      const parent = git(root, ['rev-parse', `${release}^1`]).trim();
      const onBase =
        git(root, ['merge-base', '--is-ancestor', from, parent], { allowFail: true }).status === 0;
      const stale = `the release was cut on ${parent.slice(0, 12)}, not on the current base ${from.slice(0, 12)}; re-run "npm run release:apply" on current main`;
      const headParents = git(root, ['rev-list', '--parents', '-n', '1', head])
        .trim()
        .split(' ')
        .slice(1);
      if (onBase) {
        failures.push(...featureFailures(root, from, parent));
        failures.push(...featureFailures(root, release, head));
      } else if (headParents.length === 2 && headParents[0] === from) {
        // GitHub's PR merge commit of a release cut on an older main: judge
        // the merge itself. It passes when it is apply(base), i.e. main moved
        // in ways the release does not care about (docs, tooling).
        if (releaseMismatch(root, head, from)) failures.push(stale);
      } else {
        failures.push(stale);
        failures.push(...featureFailures(root, release, head));
      }
    }
  }

  const range = `${from.slice(0, 12)}..${head.slice(0, 12)}`;
  if (failures.length) {
    console.error(`release check failed on ${range} (${arm} arm):`);
    for (const f of failures) console.error(`  ${f}`);
    return 1;
  }
  console.log(`release check OK on ${range} (${arm} arm)`);
  return 0;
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
        waitSecs: numberFlag(args, '--wait-secs', 'RELEASE_WAIT_SECS', 3600),
        pollSecs: numberFlag(args, '--poll-secs', 'RELEASE_POLL_SECS', 15),
      });
    }
    if (cmd === 'check') {
      const i = args.indexOf('--base');
      if (i >= 0 && !args[i + 1]) throw new ReleaseError(2, '--base requires a revision');
      return checkRelease(root, { base: i >= 0 ? args[i + 1] : undefined });
    }
    console.error(
      'usage: node scripts/release.mjs plan [--json] | apply | tag [--dry-run] [--wait-secs N] [--poll-secs N] | check [--base <rev>]'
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

if (isEntry(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}

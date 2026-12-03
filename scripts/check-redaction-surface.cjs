#!/usr/bin/env node
// §4.6 redaction surface ratchet (plan Phase 6, Layer 3).
//
// Layers 1-2 (eslint.config.js) ban raw DOM content reads, but ONLY inside the
// files they enumerate — `no-restricted-syntax` cannot notice a *new file* or a
// *new client-reachable route*. This script is the file-list / route-list
// ratchet: it recomputes the redaction surface from source and fails when it
// drifts from the committed manifest, forcing a conscious redaction decision on
// every surface change (the plan's goal: change the default from "silently
// leak" to "fail the build").
//
// Surface = six committed sets in packages/ui-bridge/redaction-surface.manifest.json:
//   1. `routes`            — every entry in `UI_BRIDGE_ROUTES` (server/types.ts).
//                            A new client-reachable route is the way a new leak
//                            reaches a client; adding one must be a deliberate,
//                            reviewed act.
//   2. `projectionModules` — the eslint Layer-2 `files` list (delimited by
//                            `redaction-surface:projection-modules:{start,end}`
//                            sentinels in eslint.config.js). Kept in lockstep so
//                            the guarded surface is a single committed artifact,
//                            and each entry is proven to still resolve to a file.
//   3. `packageGuardExemptions` — the eslint Layer-1 `ignores` list (sentinels
//                            `redaction-surface:package-guard-exemptions:{start,end}`).
//                            Every entry is EXEMPT from all §4.6 rules — the
//                            sanctioned-reader allowlist is the guard's one
//                            escape hatch, so widening it must trip the ratchet.
//   4. `projectionModuleIgnores` — the eslint Layer-2 `ignores` list (sentinels
//                            `redaction-surface:projection-module-ignores:{start,end}`).
//                            An added entry silently disables the raw-read ban
//                            for a projection module while the `files` list
//                            still matches — only test globs belong here.
//   5. `additiveGuardScopes` — the `files`/`ignores` of an ADDITIVE guard block
//                            (sentinels `redaction-surface:additive-guard-scopes:{start,end}`),
//                            e.g. the density core's purity block. Its ignores
//                            exempt nothing from §4.6 because the block is
//                            parsed and proven additive (scripts/lib/additive-guard-block.cjs).
//   6. `globallyIgnoredSources` — the tracked SDK source files the whole config
//                            ignores (ESLint's own `isPathIgnored`), whatever
//                            pattern ignores them. Such a file is linted by
//                            nothing, so the set may only grow consciously.
//
// Every list above is read from eslint.config.js TEXT, which sees only blocks
// that spell a `packages/ui-bridge/src/` literal. So the check also decides by
// what each block MATCHES (scripts/lib/redaction-guard-reach.cjs, ESLint's own
// config resolution over the tracked SDK files): any block other than the two
// sanctioned ones that sets `no-restricted-syntax` and reaches SDK source —
// through `**/density/**`, `**/*.ts`, `packages/*/src/**`, no `files`, or a
// spread copy of another block — fails the check in both modes.
// It then lints a canary (one violation per selector) as every guarded SDK
// file through ESLint's own per-file config lookup and requires every selector
// to report, and requires every SDK file to resolve the root config file, so a
// nested eslint.config.* (even one exporting `[]`), a processor, or a parser /
// language override that blanks the code fails too; and it ratchets the two sanctioned
// blocks' selector lists (`layer1Selectors`, `projectionSelectors`) so that
// dropping a selector family from both blocks at once is a manifest change.
// Finally it lints every guarded file's REAL text and refuses any inline
// configuration (`/* eslint no-restricted-syntax: off */`, `/* eslint-disable */`,
// `eslint-disable[-next]-line no-restricted-syntax`, ...) that suppresses,
// weakens or replaces the guard there — directives for other rules are kept —
// and ratchets the directive forms its positive control proves it refuses
// (`inlineDirectiveControls`). Follow-up e9c61900. The same probe covers the
// ADDITIVE guard blocks (the density core's purity block: no-restricted-globals
// and no-restricted-imports), follow-up b771dc76. It asserts that the root
// `lint` script and CI's lint job lint every guarded file (follow-up a75007b9),
// and reports its own failures (a blind positive control, a lint that did not
// run) under their own header, apart from bypasses to remove (follow-up
// 697bfc0f).
//
// Usage:
//   node scripts/check-redaction-surface.cjs            # verify (CI, before Lint)
//   node scripts/check-redaction-surface.cjs --update   # regenerate the manifest
//
// Plan: D:/qontinui-root/plans/2026-07-20-ui-bridge-structural-redaction-enforcement.md  (Layer 3)

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { additiveGuardBlockProblems } = require('./lib/additive-guard-block.cjs');
const { guardReachProblems, trackedSuppressionInputs } = require('./lib/redaction-guard-reach.cjs');
const { lintCoverageProblems } = require('./lib/lint-coverage.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const TYPES_TS = path.join(REPO_ROOT, 'packages/ui-bridge/src/server/types.ts');
const ESLINT_CONFIG = path.join(REPO_ROOT, 'eslint.config.js');
const MANIFEST = path.join(REPO_ROOT, 'packages/ui-bridge/redaction-surface.manifest.json');

const UPDATE = process.argv.includes('--update');

// --- 1. Live routes from UI_BRIDGE_ROUTES (TS AST) --------------------------
function liveRoutes() {
  const src = fs.readFileSync(TYPES_TS, 'utf8');
  const sf = ts.createSourceFile(TYPES_TS, src, ts.ScriptTarget.Latest, true);
  let arr = null;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'UI_BRIDGE_ROUTES' &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      arr = node.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!arr) {
    throw new Error(`Could not find UI_BRIDGE_ROUTES array literal in ${TYPES_TS}`);
  }
  const routes = [];
  for (const el of arr.elements) {
    if (!ts.isObjectLiteralExpression(el)) {
      throw new Error(
        'UI_BRIDGE_ROUTES contains a non-object-literal entry (spread/computed?). ' +
          'The ratchet needs plain { method, path, handler } literals — update the parser.'
      );
    }
    const get = (key) => {
      const prop = el.properties.find(
        (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === key
      );
      if (!prop || !ts.isStringLiteralLike(prop.initializer)) return null;
      return prop.initializer.text;
    };
    const method = get('method');
    const routePath = get('path');
    const handler = get('handler');
    if (!method || !routePath || !handler) {
      throw new Error(
        `UI_BRIDGE_ROUTES entry is missing a string method/path/handler near "${el.getText(sf).slice(0, 80)}"`
      );
    }
    routes.push(`${method} ${routePath} -> ${handler}`);
  }
  // Stable, order-independent (route table order is not semantically meaningful).
  // De-duped: two entries that stringify identically collapse. That is safe for
  // this ratchet's purpose — it exists to catch a NEW client-reachable route
  // (an addition always yields a distinct string and trips the check); a pair of
  // literal duplicates is a route-table authoring bug caught by review, not a
  // redaction concern. There are no duplicates today (198 entries, 198 unique).
  return [...new Set(routes)].sort();
}

// --- 2. Live eslint-surface lists from eslint.config.js sentinels ----------
const SENTINEL_NAMES = [
  'projection-modules',
  'package-guard-exemptions',
  'projection-module-ignores',
  'additive-guard-scopes',
];
const SRC_PREFIX = 'packages/ui-bridge/src/';

function sentinelRange(src, name) {
  const startMarker = `redaction-surface:${name}:start`;
  const endMarker = `redaction-surface:${name}:end`;
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(
      `Could not find the redaction-surface:${name}:{start,end} sentinels in eslint.config.js`
    );
  }
  return [start + startMarker.length, end];
}

// Generic sentinel-block extractor. FAILS CLOSED on any entry shape it does
// not understand: after stripping `//` comment lines, every single-quoted
// string in the block must start with `packages/ui-bridge/src/`, and the
// remaining code must contain no spread / template literal / double-quoted
// string — otherwise an ignores entry written in another idiomatic shape
// (`'**/*.stories.ts'`, `...SHARED_GLOBS`, a backtick string) would be an
// eslint-effective exemption that is INVISIBLE to this ratchet, which is the
// exact silent-guard-disable the ratchet exists to prevent.
function liveSentinelList(name) {
  const src = fs.readFileSync(ESLINT_CONFIG, 'utf8');
  const [start, end] = sentinelRange(src, name);
  const block = src.slice(start, end);
  // Strip line comments so prose (backticks, apostrophes, path mentions)
  // cannot be mistaken for — or hide — array entries. Quotes never span
  // lines here ([^'\n]), so an apostrophe in a trailing comment cannot flip
  // quote parity for later lines. Deliberately NOT handled (both fail
  // toward noise, never toward a hidden exemption): /* */ block comments
  // are not stripped, so a commented-out src path still counts as an entry
  // (use // comments in these blocks); a trailing // comment containing a
  // quoted token or `...` throws the shape error below.
  const code = block
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  const strings = [...code.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]);
  const bad = strings.filter((s) => !s.startsWith(SRC_PREFIX));
  if (bad.length) {
    throw new Error(
      `redaction-surface:${name}: entries the ratchet cannot track (must be single-quoted ` +
        `'${SRC_PREFIX}...' literals): ${bad.join(', ')}`
    );
  }
  const residue = code.replace(/'[^'\n]*'/g, '');
  if (/\.\.\.|`|"/.test(residue)) {
    throw new Error(
      `redaction-surface:${name}: the block contains a spread, template literal or ` +
        `double-quoted string — the ratchet only understands single-quoted ` +
        `'${SRC_PREFIX}...' literals. Rewrite the entry or extend the parser.`
    );
  }
  return [...new Set(strings)].sort();
}
const liveProjectionModules = () => liveSentinelList('projection-modules');
const livePackageGuardExemptions = () => liveSentinelList('package-guard-exemptions');
const liveProjectionModuleIgnores = () => liveSentinelList('projection-module-ignores');

// 5. `additiveGuardScopes` — the `files`/`ignores` of an ADDITIVE guard block
// (sentinels `redaction-surface:additive-guard-scopes:{start,end}`), such as
// the density core's purity block. Its `ignores` only narrow where the block's
// own extra rules apply, so they exempt nothing from §4.6 — PROVIDED the block
// is provably additive: keys exactly files / ignores / rules, `files` present
// (an ignores-only object is a GLOBAL ignore), and `rules` setting only
// no-restricted-globals / no-restricted-imports (never `no-restricted-syntax`,
// which would REPLACE the package-wide selectors for its files). That is
// checked on the parsed config by scripts/lib/additive-guard-block.cjs, fail
// closed, with its own self-test. Scope changes are recorded in the manifest
// like the other lists.
function liveAdditiveGuardScopes() {
  const list = liveSentinelList('additive-guard-scopes');
  const problems = additiveGuardBlockProblems(fs.readFileSync(ESLINT_CONFIG, 'utf8'));
  if (problems.length) {
    throw new Error(
      'redaction-surface:additive-guard-scopes: the block is not provably additive, so its ' +
        'src paths could exempt files from §4.6: ' +
        problems.join('; ')
    );
  }
  return list;
}

// Layer-0 backstop: every `'packages/ui-bridge/src/...'` string in
// eslint.config.js must sit INSIDE one of the three ratcheted sentinel blocks,
// except the Layer-1 `files` pair (allowlisted verbatim, so NARROWING the
// Layer-1 scope also trips this). Catches the third escape hatch: a src path
// added to the GLOBAL ignores block (which exempts the file from every rule,
// §4.6 included — the "generated file → global ignore" path is idiomatic), or
// a new config block targeting src files outside the ratchet's view.
const LAYER1_FILES_ALLOWLIST = new Set([
  'packages/ui-bridge/src/**/*.ts',
  'packages/ui-bridge/src/**/*.tsx',
]);
function unratchetedSrcRefs() {
  const src = fs.readFileSync(ESLINT_CONFIG, 'utf8');
  const ranges = SENTINEL_NAMES.map((n) => sentinelRange(src, n));
  const offenders = [];
  for (const m of src.matchAll(/'([^'\n]*)'/g)) {
    const s = m[1];
    if (!s.includes(SRC_PREFIX)) continue;
    if (LAYER1_FILES_ALLOWLIST.has(s)) {
      // Allowlisted ONLY at its legitimate home: a `files:` declaration line.
      // The identical string inside a global `ignores` array would be the
      // MAXIMAL exemption (every src file, every rule) — position matters,
      // not value. If prettier ever wraps the Layer-1 `files` array onto
      // multiple lines this fails loudly; update the check consciously.
      const lineStart = src.lastIndexOf('\n', m.index) + 1;
      const lineEnd = src.indexOf('\n', m.index);
      const line = src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd);
      if (/^\s*files:\s*\[/.test(line)) continue;
    }
    const inSentinel = ranges.some(([a, b]) => m.index >= a && m.index < b);
    if (!inSentinel) offenders.push(s);
  }
  return offenders;
}

// --- 3. Prove each listed path still resolves to a file --------------------
// Concrete paths get a real existence check (a renamed module or sanctioned
// reader leaves a dead entry). Glob entries only prove their base dir still
// contains TS — meaningful for "<dir>/**/*.ts" projection shapes like
// recording/**; vacuous for package-rooted test globs (dead-pattern detection
// is not attempted for those).
function unresolvedModules(modules) {
  const missing = [];
  for (const glob of modules) {
    const abs = path.join(REPO_ROOT, glob);
    if (glob.includes('*')) {
      const base = path.join(REPO_ROOT, glob.slice(0, glob.indexOf('*')).replace(/\/$/, ''));
      if (!dirHasTs(base)) missing.push(glob);
    } else if (!fs.existsSync(abs)) {
      missing.push(glob);
    }
  }
  return missing;
}
function dirHasTs(dir) {
  let ok = false;
  const walk = (d) => {
    if (ok || !fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ok) return;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.ts') || ent.name.endsWith('.tsx')) ok = true;
    }
  };
  walk(dir);
  return ok;
}

function diff(committed, live) {
  const c = new Set(committed);
  const l = new Set(live);
  return {
    added: live.filter((x) => !c.has(x)), // present in source, absent from manifest
    removed: committed.filter((x) => !l.has(x)), // in manifest, gone from source
  };
}

// --- 4. Match-based guard reach (ESLint's own config resolution) -----------
// The text checks above see only blocks that spell a src literal. This one
// loads the config array and asks ESLint which tracked SDK source files each
// block reaches (scripts/lib/redaction-guard-reach.cjs): a block that sets
// `no-restricted-syntax` for SDK files through ANY pattern (`**/density/**`,
// `**/*.ts`, `packages/*/src/**`, no `files`, a spread copy of another block)
// is refused unless it is one of the two sanctioned blocks, and the SDK files
// the config ignores outright are ratcheted as `globallyIgnoredSources`.
function trackedSdkFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--', SRC_PREFIX], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  const files = out.split('\0').filter((f) => /\.(ts|tsx)$/.test(f));
  if (!files.length) throw new Error(`git ls-files found no tracked .ts/.tsx under ${SRC_PREFIX}`);
  return files;
}
async function liveGuardReach(lists) {
  const mod = await import(pathToFileURL(ESLINT_CONFIG).href);
  return guardReachProblems({
    configs: mod.default,
    cwd: REPO_ROOT,
    sdkFiles: trackedSdkFiles(),
    sanctioned: {
      layer1Files: [...LAYER1_FILES_ALLOWLIST],
      layer1Ignores: lists.packageGuardExemptions,
      projectionFiles: lists.projectionModules,
      projectionIgnores: lists.projectionModuleIgnores,
    },
    // What actually runs: ESLint's own per-file config lookup, exactly as
    // `npm run lint` resolves it, so a nested eslint.config.* is seen too.
    lintOptions: { cwd: REPO_ROOT },
    rootConfigFile: ESLINT_CONFIG,
    // The comment-free twin: tracked eslint-suppressions.json files and the
    // lint commands (package scripts, workflow lines). Required in this mode.
    suppressionInputs: trackedSuppressionInputs(REPO_ROOT, SRC_PREFIX),
    // The additive guard blocks (the density core's purity block): their
    // rules get the same inline-directive probe over the files they reach.
    additiveScopes: lists.additiveGuardScopes,
  });
}

// --- 5. The lint run covers every guarded file -------------------------------
// Every guard above is a lint rule, so it guards nothing in a file the lint
// run never reaches: the root `lint` script and CI's lint job must both cover
// every guarded file (scripts/lib/lint-coverage.cjs).
const CI_WORKFLOW = '.github/workflows/ci.yml';
const CI_LINT_JOB = 'lint-and-test';
function liveLintCoverage(guardedFiles) {
  return lintCoverageProblems({
    guardedFiles,
    packageJson: fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    workflow: {
      rel: CI_WORKFLOW,
      text: fs.readFileSync(path.join(REPO_ROOT, CI_WORKFLOW), 'utf8'),
    },
    job: CI_LINT_JOB,
  });
}

// --- main ------------------------------------------------------------------
async function main() {
  let surface;
  let unratcheted;
  let reach;
  let coverage;
  try {
    surface = {
      $comment:
        'Committed §4.6 redaction surface (routes + Layer-2 projection modules + guard exemption lists). ' +
        'Auto-generated — regenerate with `npm run redaction:surface:update`. ' +
        'A drift here fails CI so a new route/projection/exemption gets a conscious redaction decision. ' +
        'Plan: plans/2026-07-20-ui-bridge-structural-redaction-enforcement.md (Layer 3).',
      packageGuardExemptions: livePackageGuardExemptions(),
      projectionModuleIgnores: liveProjectionModuleIgnores(),
      projectionModules: liveProjectionModules(),
      additiveGuardScopes: liveAdditiveGuardScopes(),
      globallyIgnoredSources: [],
      layer1Selectors: [],
      projectionSelectors: [],
      inlineDirectiveControls: [],
      routes: liveRoutes(),
    };
    unratcheted = unratchetedSrcRefs();
    reach = await liveGuardReach(surface);
    surface.globallyIgnoredSources = reach.ignoredSdkFiles;
    surface.layer1Selectors = reach.layer1Selectors;
    surface.projectionSelectors = reach.projectionSelectors;
    surface.inlineDirectiveControls = reach.inlineDirectiveControls;
  } catch (e) {
    // Fail closed with an actionable message rather than a raw stack. Reached if
    // UI_BRIDGE_ROUTES changed shape (e.g. shorthand `{ method }`, quoted keys, a
    // spread, or a computed value) beyond what the AST parser handles.
    console.error('ERROR: could not compute the §4.6 redaction surface from source:');
    console.error(`  ${e.message}`);
    console.error(
      '  If the route table style changed, update the parser in scripts/check-redaction-surface.cjs.'
    );
    process.exit(1);
  }

  // The lint-coverage read has its own failure: it reads package.json and the
  // CI workflow, not the route table, so the remedy above would mislead.
  try {
    coverage = liveLintCoverage(reach.guardedFiles);
  } catch (e) {
    console.error(
      `ERROR: could not read the lint run from package.json or ${CI_WORKFLOW} (fail closed):`
    );
    console.error(`  ${e.message}`);
    console.error(
      `  Check that package.json parses and ${CI_WORKFLOW} is readable YAML; the lint-coverage`
    );
    console.error('  reader is scripts/lib/lint-coverage.cjs.');
    process.exit(1);
  }

  // The Layer-0 backstop fails BOTH modes — an unratcheted src ref cannot be
  // recorded into the manifest; it must be moved into a sentinel block (or, for
  // a deliberate Layer-1 `files` change, added to LAYER1_FILES_ALLOWLIST here).
  // The match-based guard-reach check also fails BOTH modes: a block that
  // overrides the §4.6 selectors for SDK files is a config defect, not a surface
  // change the manifest could record.
  if (reach.problems.length) {
    console.error('');
    console.error(
      'ERROR: eslint.config.js switches the §4.6 Layer-1 guards off (or weakens them) for SDK'
    );
    console.error(
      '       source. Decided by what each block MATCHES (ESLint config resolution over the'
    );
    console.error(
      '       tracked packages/ui-bridge/src files), not by its text. Add rules to SDK files'
    );
    console.error(
      '       through an additive block (no-restricted-globals / no-restricted-imports), or'
    );
    console.error('       compose selectors into the two sanctioned blocks.');
    for (const p of reach.problems) console.error(`   ! ${p}`);
    process.exit(1);
  }

  // Both modes: the check could not establish its own verdict. Reported apart
  // from the bypasses below, because there is nothing in the tree to remove.
  if (reach.checkProblems.length) {
    console.error('');
    console.error(
      'ERROR: the guard-reach check itself failed (fail closed): it could not establish whether'
    );
    console.error(
      '       a guard is switched off, so it does not pass. This is a defect in the check or its'
    );
    console.error(
      '       environment (scripts/lib/redaction-guard-reach.cjs, inline-directive-probe.cjs),'
    );
    console.error('       not a directive to remove from SDK source.');
    for (const p of reach.checkProblems) console.error(`   ! ${p}`);
    process.exit(1);
  }

  // Both modes: the lint run itself does not reach every guarded file.
  if (coverage.length) {
    console.error('');
    console.error(
      'ERROR: the lint run does not cover every guarded SDK file. Every guard this check proves'
    );
    console.error(
      '       is a lint rule, so it is off for a file `npm run lint` or CI never lints.'
    );
    for (const p of coverage) console.error(`   ! ${p}`);
    process.exit(1);
  }

  // Also both modes: the guard switched off from outside eslint.config.js.
  if (reach.sourceBypassProblems.length) {
    console.error('');
    console.error(
      'ERROR: something outside eslint.config.js switches the §4.6 Layer-1 guard off for SDK'
    );
    console.error(
      '       source (or an additive guard off for the files it reaches): an SDK file’s own inline'
    );
    console.error(
      '       configuration, a tracked eslint-suppressions.json, or a lint command flag. Each line'
    );
    console.error('       names the file. Remove it; for the §4.6 guard a sanctioned reader');
    console.error('       belongs in the package-guard-exemptions list in eslint.config.js.');
    for (const p of reach.sourceBypassProblems) console.error(`   ! ${p}`);
    process.exit(1);
  }

  if (unratcheted.length) {
    console.error('');
    console.error(
      "ERROR: eslint.config.js references a 'packages/ui-bridge/src/...' path OUTSIDE the"
    );
    console.error(
      '       ratcheted §4.6 sentinel blocks. A src path in the global ignores (or a new config'
    );
    console.error(
      '       block) can exempt files from every §4.6 rule invisibly to this ratchet. Move the'
    );
    console.error(
      '       entry into a sentinel-tracked list, or update the parser/allowlist consciously.'
    );
    for (const s of unratcheted) console.error(`   ! ${s}`);
    process.exit(1);
  }

  if (UPDATE) {
    fs.writeFileSync(MANIFEST, JSON.stringify(surface, null, 2) + '\n');
    console.log(
      `redaction:surface:update — wrote ${surface.routes.length} routes, ` +
        `${surface.projectionModules.length} projection modules, ` +
        `${surface.packageGuardExemptions.length} guard exemptions, ` +
        `${surface.projectionModuleIgnores.length} projection ignores, ` +
        `${surface.additiveGuardScopes.length} additive guard scopes, ` +
        `${surface.globallyIgnoredSources.length} globally ignored sources to redaction-surface.manifest.json`
    );
    process.exit(0);
  }

  if (!fs.existsSync(MANIFEST)) {
    console.error(
      'ERROR: packages/ui-bridge/redaction-surface.manifest.json is missing. ' +
        'Run `npm run redaction:surface:update` and commit it.'
    );
    process.exit(1);
  }

  const committed = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const routeDiff = diff(committed.routes || [], surface.routes);
  const modDiff = diff(committed.projectionModules || [], surface.projectionModules);
  const exemptDiff = diff(committed.packageGuardExemptions || [], surface.packageGuardExemptions);
  const ignoreDiff = diff(committed.projectionModuleIgnores || [], surface.projectionModuleIgnores);
  const additiveDiff = diff(committed.additiveGuardScopes || [], surface.additiveGuardScopes);
  const ignoredDiff = diff(committed.globallyIgnoredSources || [], surface.globallyIgnoredSources);
  const l1SelDiff = diff(committed.layer1Selectors || [], surface.layer1Selectors);
  const projSelDiff = diff(committed.projectionSelectors || [], surface.projectionSelectors);
  const controlDiff = diff(
    committed.inlineDirectiveControls || [],
    surface.inlineDirectiveControls
  );
  // Existence-check both file lists — with opposite dispositions: a projection
  // module that no longer resolves is DEAD GUARD COVERAGE; an exemption that no
  // longer resolves is a DEAD ALLOWLIST ENTRY (a renamed sanctioned reader).
  const missingModules = unresolvedModules(surface.projectionModules);
  const missingExemptions = unresolvedModules(surface.packageGuardExemptions);

  let failed = false;

  if (routeDiff.added.length || routeDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: the UI Bridge route surface changed. A new or renamed route may project element'
    );
    console.error(
      '       content to a client. Confirm its §4.6 redaction disposition (does it emit element'
    );
    console.error(
      '       value/textContent/labels? if so, route through core/redaction minters), then run'
    );
    console.error('       `npm run redaction:surface:update` and commit the manifest.');
    for (const r of routeDiff.added) console.error(`   + (new in source)   ${r}`);
    for (const r of routeDiff.removed) console.error(`   - (gone from source) ${r}`);
  }

  if (modDiff.added.length || modDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: the §4.6 Layer-2 projection-module list (eslint.config.js) drifted from the manifest.'
    );
    console.error('       Run `npm run redaction:surface:update` and commit the manifest.');
    for (const m of modDiff.added) console.error(`   + (new in eslint) ${m}`);
    for (const m of modDiff.removed) console.error(`   - (gone from eslint) ${m}`);
  }

  if (exemptDiff.added.length || exemptDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: the §4.6 Layer-1 guard-exemption list (eslint.config.js ignores) drifted from the'
    );
    console.error(
      '       manifest. An exempted file is OUTSIDE every §4.6 lint rule — adding one beside the'
    );
    console.error(
      '       sanctioned readers (core/redaction.ts, core/a11y.ts) opens a raw-read channel and'
    );
    console.error(
      '       must be a deliberate, reviewed act. Confirm the redaction disposition, then run'
    );
    console.error('       `npm run redaction:surface:update` and commit the manifest.');
    for (const m of exemptDiff.added) console.error(`   + (new in eslint) ${m}`);
    for (const m of exemptDiff.removed) console.error(`   - (gone from eslint) ${m}`);
  }

  if (ignoreDiff.added.length || ignoreDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: the §4.6 Layer-2 ignore list (eslint.config.js) drifted from the manifest. An entry'
    );
    console.error(
      '       here disables the raw-read ban for a projection module while the module list still'
    );
    console.error(
      '       matches — only test globs belong here. Confirm the redaction disposition, then run'
    );
    console.error('       `npm run redaction:surface:update` and commit the manifest.');
    for (const m of ignoreDiff.added) console.error(`   + (new in eslint) ${m}`);
    for (const m of ignoreDiff.removed) console.error(`   - (gone from eslint) ${m}`);
  }

  if (additiveDiff.added.length || additiveDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: an additive guard block scope (eslint.config.js additive-guard-scopes) drifted from'
    );
    console.error(
      '       the manifest. The block was verified additive (no no-restricted-syntax, files'
    );
    console.error(
      '       present); review the scope change, then run `npm run redaction:surface:update`.'
    );
    for (const m of additiveDiff.added) console.error(`   + (new in eslint) ${m}`);
    for (const m of additiveDiff.removed) console.error(`   - (gone from eslint) ${m}`);
  }

  if (ignoredDiff.added.length || ignoredDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: the set of SDK source files eslint.config.js ignores outright drifted from the'
    );
    console.error(
      '       manifest. An ignored file is linted by NOTHING — every §4.6 rule is off for it,'
    );
    console.error(
      '       whatever pattern ignored it. Only generated files belong here. Confirm the'
    );
    console.error(
      '       redaction disposition, then run `npm run redaction:surface:update` and commit it.'
    );
    for (const m of ignoredDiff.added) console.error(`   + (newly ignored) ${m}`);
    for (const m of ignoredDiff.removed) console.error(`   - (no longer ignored) ${m}`);
  }

  for (const [what, d] of [
    ['Layer-1', l1SelDiff],
    ['projection', projSelDiff],
  ]) {
    if (!d.added.length && !d.removed.length) continue;
    failed = true;
    console.error('');
    console.error(
      `ERROR: the sanctioned ${what} block's no-restricted-syntax selectors drifted from the`
    );
    console.error(
      '       manifest. A dropped selector is a §4.6 guard switched off for every file the'
    );
    console.error('       block reaches. Confirm the change is deliberate, then run');
    console.error('       `npm run redaction:surface:update` and commit the manifest.');
    for (const m of d.added) console.error(`   + (new in eslint) ${m.slice(0, 160)}`);
    for (const m of d.removed) console.error(`   - (gone from eslint) ${m.slice(0, 160)}`);
  }

  if (controlDiff.added.length || controlDiff.removed.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: the inline-directive forms the guard-reach check proves it refuses on every run'
    );
    console.error(
      '       (directiveControls in scripts/lib/inline-directive-probe.cjs, per guarded rule) drifted'
    );
    console.error(
      '       from the manifest. A dropped form is a way to switch a guard off in an SDK file that'
    );
    console.error('       is no longer proven caught. Confirm the change is deliberate, then run');
    console.error('       `npm run redaction:surface:update` and commit the manifest.');
    for (const m of controlDiff.added) console.error(`   + (new control) ${m}`);
    for (const m of controlDiff.removed) console.error(`   - (control gone) ${m}`);
  }

  if (missingModules.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: a §4.6 projection module no longer resolves to any file — its guard coverage is dead:'
    );
    for (const m of missingModules) console.error(`   ! ${m}`);
  }

  if (missingExemptions.length) {
    failed = true;
    console.error('');
    console.error(
      'ERROR: a §4.6 guard-exemption entry no longer resolves to any file — a dead allowlist'
    );
    console.error(
      '       entry (renamed sanctioned reader?). Remove or update it in eslint.config.js, then'
    );
    console.error('       run `npm run redaction:surface:update`.');
    for (const m of missingExemptions) console.error(`   ! ${m}`);
  }

  if (failed) process.exit(1);

  console.log(
    `redaction:check-surface OK — ${surface.routes.length} routes, ` +
      `${surface.projectionModules.length} projection modules, ` +
      `${surface.packageGuardExemptions.length} guard exemptions, ` +
      `${surface.projectionModuleIgnores.length} projection ignores, ` +
      `${surface.additiveGuardScopes.length} additive guard scopes, ` +
      `${surface.globallyIgnoredSources.length} globally ignored sources match the committed ` +
      `surface (${surface.layer1Selectors.length} Layer-1 / ${surface.projectionSelectors.length} projection selectors); ` +
      `no other block reaches SDK source with no-restricted-syntax, every guarded file reports the §4.6 canary, ` +
      `no guarded file's inline configuration, tracked eslint-suppressions.json or lint flag switches the guard off ` +
      `(${surface.inlineDirectiveControls.length} directive forms proven refused), and the root lint script and CI's ` +
      `${CI_LINT_JOB} job lint every guarded file`
  );
}

main().catch((e) => {
  console.error('ERROR: the §4.6 redaction-surface check failed to run:');
  console.error(`  ${e && e.stack ? e.stack : e}`);
  process.exit(1);
});

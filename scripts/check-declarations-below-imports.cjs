#!/usr/bin/env node
// Declarations-below-imports ratchet — refuses a top-level statement that sits
// above or between the import declarations of a non-test `packages/*/src` file.
//
// WHY THIS EXISTS
//
// ES import declarations are hoisted: every import is evaluated before any
// other statement in its module, wherever it is written. A `const` written
// between two imports therefore already runs after both of them. The source
// says otherwise, and the file's header no longer shows where its imports end.
// At 4f276546 eight declarations in seven files sat above or between their
// file's imports, and nothing refused a ninth (plan
// 2026-12-13-game-bridge-followups-residue, Phase 9).
//
// WHAT IT CHECKS
//
// In every packages/*/src/**/*.{ts,tsx} file (the source glob of the root
// `lint` script), no top-level statement may come before the file's LAST import
// declaration, except:
//   - an import: `import … from '…'`, `import '…'` or `import x = require('…')`
//     (an alias `import x = A.B` names no module, so it is not one);
//   - an export declaration: `export … from '…'`, `export * from '…'`, or a
//     local `export { a, b }` list. None of them binds a name in module scope,
//     and modules here deliberately group a re-export with the import of the
//     same module (packages/ui-bridge/src/native/core/types.ts);
//   - the directive prologue (`'use client'`).
// Any other statement before the last import is refused and named by path:line.
// That includes a `const`, a function, a class, an interface, a type alias, a
// `declare const`, an `export default` and an expression statement.
//
// Only an `import` sets that boundary. An `export … from` is a module request
// too, but it never moves the boundary, deliberately: a type-only re-export is
// erased, and a re-export of a module an import above already requests adds no
// request, so neither changes run order. (Every re-export that follows a
// statement today is one of the two; a value re-export that is the first
// run-time request of its module (an `import type` above requests nothing)
// would change it, and passes as well.)
//
// Files are PARSED with the TypeScript compiler (which the root `npm ci`
// already installs), not grepped. An import or a declaration spans lines, a
// parser reads only the module's top level, and it cannot take `import` inside
// a string, a comment or a `declare module` block for a statement of the file.
//
// EXCLUDED: test files. These are release.mjs's `isTestPath` (`*.test.*`,
// `*.spec.*`, `__tests__/`, `__snapshots__/`, `tests/`), imported from there so
// the two cannot drift, plus `*.test-d.ts`. vitest hoists `vi.hoisted` and
// `vi.mock` above the imports, and test files write them there so that source
// order matches run order (e.g.
// packages/ui-bridge-headless/src/launcher.context-options.test.ts).
//
// EXCLUDED: every file the root ESLint config does not lint, as ESLint's own
// `isPathIgnored` resolves it. Today those are the generated files its global
// ignores name: diagnostics/codes.generated.ts and the density/ and
// observation/ copies in ui-bridge-headless. Their generators own them
// (scripts/gen-diagnostics.ts, sync-density.mjs, sync-observation.mjs), so a
// misplaced declaration in one is fixed at its source: the generator, or the
// canonical copy under packages/ui-bridge/src, which this check reads.
//
// A RUN THAT CHECKED NOTHING IS NOT A PASS. It exits 2 (UNKNOWN), never 0, when
// it finds no source file left to read, when ESLint cannot say which files it
// ignores, or when a file does not parse (its statements were never read). A
// definite failure (exit 1) outranks an UNKNOWN.
//
// Usage:
//   node scripts/check-declarations-below-imports.cjs              # verify packages/*/src (CI)
//   node scripts/check-declarations-below-imports.cjs --root <dir> # verify <dir>/packages/*/src (the self-test's fixtures)
//   node scripts/check-declarations-below-imports.test.cjs         # the fixture self-test
//
// Exit codes: 0 no statement above or between imports / 1 at least one /
// 2 UNKNOWN — nothing, or not everything, was checked.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

const SCANNED_EXTENSIONS = new Set(['.ts', '.tsx']);

/** Directories the walk never enters: ESLint ignores them by default as well. */
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

/** vitest type-test files, which `isTestPath`'s `.test.` pattern does not match. */
const TYPE_TEST_SUFFIX = '.test-d.ts';

/** The longest statement excerpt a failure line quotes. */
const EXCERPT_LIMIT = 80;

function parseArgs(argv) {
  let root = path.resolve(__dirname, '..');
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      root = path.resolve(argv[i + 1]);
      i += 1;
    } else {
      process.stderr.write(
        `check-declarations-below-imports: unknown argument ${JSON.stringify(argv[i])}\n`
      );
      process.exit(2);
    }
  }
  return { root };
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function walk(dir, onFile) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort(byName)) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(full, onFile);
    } else if (entry.isFile()) onFile(full);
  }
}

/** Every packages/<name>/src file with a scanned extension, as absolute paths. */
function collectSources(root) {
  const files = [];
  const packagesDir = path.join(root, 'packages');
  if (!fs.existsSync(packagesDir)) return files;
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true }).sort(byName)) {
    if (!entry.isDirectory()) continue;
    const srcDir = path.join(packagesDir, entry.name, 'src');
    if (!fs.existsSync(srcDir)) continue;
    walk(srcDir, (file) => {
      if (SCANNED_EXTENSIONS.has(path.extname(file))) files.push(file);
    });
  }
  return files;
}

/** release.mjs's test-file rule. A dynamic import, because its top-level await refuses `require`. */
async function loadIsTestPath() {
  const { isTestPath } = await import(pathToFileURL(path.join(__dirname, 'release.mjs')).href);
  if (typeof isTestPath !== 'function') {
    throw new Error('scripts/release.mjs no longer exports isTestPath');
  }
  return isTestPath;
}

/** True for a test file (header): `isTestPath`, plus vitest's `*.test-d.ts`. */
function isTestFile(rel, isTestPath) {
  return isTestPath(rel) || rel.endsWith(TYPE_TEST_SUFFIX);
}

/** `import … from '…'`, `import '…'`, or `import x = require('…')`. */
function isImport(statement) {
  if (ts.isImportDeclaration(statement)) return true;
  return (
    ts.isImportEqualsDeclaration(statement) &&
    ts.isExternalModuleReference(statement.moduleReference)
  );
}

/** A directive: a string-literal expression statement (`'use client';`). */
function isDirective(statement) {
  return ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
}

/** The statement's first line, as a failure line quotes it. */
function excerpt(statement, source) {
  const first = statement.getText(source).split(/\r?\n/)[0].trim();
  return first.length > EXCERPT_LIMIT ? `${first.slice(0, EXCERPT_LIMIT - 1)}…` : first;
}

/** Parse one file and return the top-level statements it places before its last import. */
function scanFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const kind = path.extname(file) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);

  // `parseDiagnostics` is the parser's own error list. A file that did not
  // parse can yield a statement list that is not the file's, so a file with any
  // parse error, or a compiler that no longer exposes the list, counts as NOT
  // READ rather than as clean.
  if (!Array.isArray(source.parseDiagnostics)) {
    return {
      unreadable: 'this typescript version exposes no parseDiagnostics to confirm the parse',
    };
  }
  if (source.parseDiagnostics.length > 0) {
    const first = source.parseDiagnostics[0];
    const { line } = source.getLineAndCharacterOfPosition(first.start || 0);
    const message = ts.flattenDiagnosticMessageText(first.messageText, ' ');
    return { unreadable: `does not parse (line ${line + 1}: ${message})` };
  }

  const statements = source.statements;
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  let lastImport = -1;
  statements.forEach((statement, i) => {
    if (isImport(statement)) lastImport = i;
  });

  // The directive prologue is the leading run of directives, and only that run.
  let prologue = 0;
  while (prologue < statements.length && isDirective(statements[prologue])) prologue += 1;

  const misplaced = [];
  let exports = 0;
  for (let i = prologue; i < lastImport; i += 1) {
    const statement = statements[i];
    if (isImport(statement)) continue;
    if (ts.isExportDeclaration(statement)) {
      exports += 1;
      continue;
    }
    misplaced.push({ line: lineOf(statement), text: excerpt(statement, source) });
  }
  return {
    misplaced,
    exports,
    hasImport: lastImport >= 0,
    lastImportLine: lastImport >= 0 ? lineOf(statements[lastImport]) : null,
  };
}

/** The files ESLint's own lookup ignores, or `{ error }` when it cannot say. */
async function eslintIgnored(root, files) {
  let ESLint;
  try {
    ({ ESLint } = require('eslint'));
  } catch (e) {
    return { error: `eslint is not installed (${e.message.split('\n')[0]}) — run \`npm ci\`` };
  }
  const ignored = new Set();
  try {
    const eslint = new ESLint({ cwd: root });
    for (const file of files) if (await eslint.isPathIgnored(file)) ignored.add(file);
  } catch (e) {
    return { error: e.message.split('\n')[0] };
  }
  return { ignored };
}

async function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const rel = (file) => path.relative(root, file).split(path.sep).join('/');

  const sources = collectSources(root);
  const isTestPath = await loadIsTestPath();
  const tests = sources.filter((file) => isTestFile(rel(file), isTestPath));
  const candidates = sources.filter((file) => !isTestFile(rel(file), isTestPath));

  const unknown = [];
  const resolution = await eslintIgnored(root, candidates);
  if (resolution.error) {
    unknown.push(
      `could not resolve which files the ESLint config ignores: ${resolution.error} — no file was checked`
    );
  }
  const ignored = resolution.ignored || new Set();
  const files = resolution.error ? [] : candidates.filter((file) => !ignored.has(file));

  const misplaced = [];
  const unreadable = [];
  let withImports = 0;
  let exports = 0;
  for (const file of files) {
    const result = scanFile(file);
    if (result.unreadable) {
      unreadable.push(`${rel(file)}: ${result.unreadable}`);
      continue;
    }
    if (result.hasImport) withImports += 1;
    exports += result.exports;
    for (const found of result.misplaced) {
      misplaced.push({ ...found, file: rel(file), lastImportLine: result.lastImportLine });
    }
  }

  const tally =
    `${files.length} file(s) read, ${withImports} with an import; ` +
    `${exports} export declaration(s) before a last import allowed; ` +
    `${tests.length} test file(s) excluded; ` +
    `${ignored.size} file(s) the ESLint config ignores excluded`;

  if (!resolution.error && files.length === 0) {
    unknown.push(
      `no source file to read under ${rel(path.join(root, 'packages'))}/*/src after the exclusions`
    );
  }
  unknown.push(...unreadable.map((line) => `${line} — its statements were never read`));

  if (misplaced.length > 0) {
    const fileCount = new Set(misplaced.map((m) => m.file)).size;
    process.stderr.write(
      `\nDeclarations below imports check FAILED: ${misplaced.length} top-level statement(s) sit ` +
        `above or between the imports of ${fileCount} file(s).\n\n`
    );
    for (const m of misplaced) {
      process.stderr.write(
        `  ${m.file}:${m.line}  ${m.text}  (the last import is at :${m.lastImportLine})\n`
      );
    }
    process.stderr.write(
      `\nES imports are hoisted, so none of these runs before the imports it sits above: the\n` +
        `order the source shows is not the order it runs in. Move each one below its file's last\n` +
        `import, carrying its doc comment. Only an import, an export declaration (\`export … from\`,\n` +
        `\`export { … }\`) or the directive prologue may stand above the last import. Test files\n` +
        `are not checked: vi.hoisted and vi.mock belong above the imports there. (${tally}.)\n`
    );
    for (const line of unknown) process.stderr.write(`  also UNKNOWN: ${line}\n`);
    process.exit(1);
  }

  if (unknown.length > 0) {
    process.stderr.write(
      `\nDeclarations below imports check UNKNOWN — not everything was checked, so this is not a pass:\n`
    );
    for (const line of unknown) process.stderr.write(`  - ${line}\n`);
    process.stderr.write(`(${tally}.)\n`);
    process.exit(2);
  }

  process.stdout.write(
    `Declarations below imports ok: no top-level statement above or between imports (${tally}).\n`
  );
}

main().catch((e) => {
  process.stderr.write(`check-declarations-below-imports: ${e.stack || e.message}\n`);
  process.exit(2);
});

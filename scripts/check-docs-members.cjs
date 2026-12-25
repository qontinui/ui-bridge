#!/usr/bin/env node
// Documentation member check.
//
// WHY THIS EXISTS
//
// `check-docs-symbols.cjs` judges the IMPORTS of every documented example and
// nothing after them. So `docs-site/docs/react/render-logging.md` told its
// readers, since January 2026, to write
//
//     const { renderLog } = useUIBridge();
//     await renderLog.captureSnapshot({ trigger: 'manual' });
//
// — a crash, because the hook returns no `renderLog` — and no check saw it. This
// gate type-checks the examples and reports each member that does not exist.
//
// WHAT IT REPORTS, AND WHY ONLY THAT
//
// Every example goes into ONE in-memory TypeScript program, compiled against the
// `src` behind each published entry point (no build is needed). Of all the
// errors that program has, only those that say "this member does not exist" are
// kept: see MEMBER_ERRORS. An example is usually a fragment. It leaves out names,
// types of parameters and whole surroundings on purpose, and demanding that it
// compile would mean writing every fragment out as a program, which makes it
// worse to read. A member that does not exist is wrong in a fragment too.
//
// So wrong arguments and wrong types are NOT reported.
//
// HOW A FRAGMENT GETS THE NAMES IT LEAVES OUT
//
// `const { renderLog } = useUIBridge();` with no import is exactly the shape that
// has to be judged, and a name without a declaration has no type, which silences
// everything written on it. A name an example does not provide is therefore
// looked up, in this order (see provideName):
//
//   1. on the same page — another example that declares or imports it (for a
//      source comment, also the file the comment is in). A page's own type wins
//      over a type of ours that happens to have the same name;
//   2. in our published entry points. The web and the React Native packages export
//      the same hook names, so the page's subject decides first: a native entry
//      point is meant on a React Native page and nowhere else. If several packages
//      are still left, the package the page imports from decides, then the package
//      whose folder holds the page.
//
// If neither decides it, the name stays unknown and the example counts as NOT FULLY
// JUDGED (a wrong member in the rest of it is still reported). The same holds for a browser-only global on a React Native page
// (`Crypto` there is some library's, not the DOM's).
//
// So does a name that nobody provides, or that the page declares out of reach, but
// only where the example uses members of what the name stands for, or gives it
// props or an object whose keys would be judged (see hidesMembers). Fragments call
// helpers like `handleSubmit()` all the time. A use this misses, such as a member of a
// variable assigned later (`b = x(); b.a`), still counts in the summary as a member
// use with no known type.
//
// THE BLIND SPOT, PRINTED
//
// Whatever has the type `any` is not judged, and that looks exactly like a pass. The
// same goes for `never`, `{}` and `unknown`, which is what `useState([])`,
// `useState({})` and an untyped handler give a fragment. (A `@ts-ignore` in an
// example hides nothing: it is made void before the example is judged.)
// The summary therefore says how many examples were judged, how many were not and
// how many member uses had a known type; `--verbose` names them.
//
// There is no debt ledger and no waiver. A finding is fixed in the docs, or, where
// the finding is wrong, in this script.
//
// Usage:
//   node scripts/check-docs-members.cjs                    # verify (CI)
//   node scripts/check-docs-members.cjs --verbose          # also name what was not judged
//   node scripts/check-docs-members.cjs --docs-root <dir>  # judge the .md/.mdx under <dir> instead

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const {
  REPO_ROOT,
  SCRIPT_EMBEDDING_FENCE_LANGS,
  TS_FENCE_LANGS,
  blankOutsideScripts,
  distTargetToSource,
  docFiles,
  extractCodeBlocks,
  extractCommentCodeBlocks,
  readWorkspacePackages,
  rel,
  resolveSubpath,
  splitSpecifier,
  trackedSources,
} = require('./check-docs-symbols.cjs');

/**
 * The errors that say "this member does not exist".
 *
 *   2339  Property 'x' does not exist on type 'T'
 *   2551  the same, with a "did you mean"
 *   2353  Object literal may only specify known properties
 *   2561  the same, with a "did you mean"
 *   2694  Namespace 'N' has no exported member 'x' (`ub.x` as a type)
 *   2724  the same, with a "did you mean"
 *
 * The last two are also what a wrong name in an import gets, and that one is
 * check-docs-symbols.cjs's to report: see memberError.
 */
const MEMBER_ERRORS = new Set([2339, 2551, 2353, 2561, 2694, 2724]);
const EXPORT_ERRORS = new Set([2694, 2724]);

/** `b['x']` with no `x` is a 7053 that carries a 2339 or 2551 inside. */
const NOT_AN_INDEX = 7053;

/** A JSX prop that does not exist is a 2322 that carries a 2339 or 2551 inside. */
const NOT_ASSIGNABLE = 2322;

/** The errors that say "this name is declared nowhere". */
const NAME_ERRORS = new Set([
  2304, 2503, 2552, 2580, 2581, 2582, 2583, 2584, 2591, 2592, 2593, 2686, 2867, 2868, 18004,
]);

const COMPILER_OPTIONS = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  jsx: ts.JsxEmit.ReactJSX,
  types: ['node', 'react', 'react-dom'],
  strict: true,
  noEmit: true,
  esModuleInterop: true,
  skipLibCheck: true,
  resolveJsonModule: true,
  // A ```js fence is judged by JavaScript's rules, where `const o = {}; o.a = 1`
  // declares `a`.
  allowJs: true,
  checkJs: true,
};

/** `import.meta.env` is Vite's, and vite is no dependency of the root. */
const AMBIENT_FILE = path.join(REPO_ROOT, '__docs-members-ambient__.d.ts');
const AMBIENT = 'interface ImportMeta { readonly env: Record<string, any>; }\n';

/** A module that never resolves: what is imported from it has the type `any`. */
const UNKNOWN_MODULE = '__docs-members-unknown__';

const JS_FENCE_LANGS = new Set(['js', 'jsx', 'javascript', 'mjs', 'cjs']);

// ---------------------------------------------------------------------------
// 1. Examples
// ---------------------------------------------------------------------------

/**
 * The examples of one document, as `{ code, line, js }`.
 *
 * `line` is the document's own 1-based line of the example's first line. For a
 * fence that embeds a `<script>`, everything outside the script is blanked and
 * the lines stay where they are.
 */
function examplesOf(blocks) {
  const examples = [];
  for (const block of blocks) {
    const raw = block.lines.join('\n');
    if (TS_FENCE_LANGS.has(block.lang)) {
      examples.push({ code: raw, line: block.startLine, js: JS_FENCE_LANGS.has(block.lang) });
    } else if (SCRIPT_EMBEDDING_FENCE_LANGS.has(block.lang)) {
      const code = blankOutsideScripts(raw);
      if (code.trim()) examples.push({ code, line: block.startLine, js: false });
    }
  }
  return examples;
}

/**
 * Whether to read an example as TS or TSX. The fence's label does not say: this
 * corpus has JSX under ```typescript and `<T>x` assertions under ```tsx, so the
 * reading with fewer syntax errors is the right one.
 */
function extensionFor(example) {
  if (example.js) return '.jsx';
  const errors = (kind) =>
    ts.createSourceFile('x.tsx', example.code, ts.ScriptTarget.Latest, false, kind).parseDiagnostics
      .length;
  return errors(ts.ScriptKind.TSX) <= errors(ts.ScriptKind.TS) ? '.tsx' : '.ts';
}

const isRelative = (spec) => spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('@/');

function bindingNames(name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((e) => (ts.isBindingElement(e) ? bindingNames(e.name) : []));
}

/**
 * What an example provides to the other examples of its page:
 *
 *   declared  names declared at its top level
 *   exported  those of them it exports itself
 *   imported  name -> the import clause that brings it in, and its specifier
 *   nested    names declared deeper down. Nobody can use one from outside, but a
 *             page that declares `X` is not talking about OUR `X`.
 */
function provides(sf) {
  const declared = new Set();
  const exported = new Set();
  const imported = new Map();
  const nested = new Set();

  const declarations = (node) => {
    if (ts.isVariableStatement(node)) {
      return node.declarationList.declarations.flatMap((d) => bindingNames(d.name));
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      return [node.name.text];
    }
    return [];
  };

  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const spec = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name) {
        imported.set(clause.name.text, { spec, clause: clause.name.text });
      }
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        imported.set(bindings.name.text, { spec, clause: `* as ${bindings.name.text}` });
      } else if (bindings) {
        for (const e of bindings.elements) {
          const from = e.propertyName ? `${e.propertyName.text} as ` : '';
          imported.set(e.name.text, { spec, clause: `{ ${from}${e.name.text} }` });
        }
      }
      continue;
    }
    const names = declarations(statement);
    const isExported =
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault =
      isExported && statement.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    for (const name of names) {
      declared.add(name);
      if (isExported && !isDefault) exported.add(name);
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && !statement.moduleSpecifier) {
      for (const e of statement.exportClause.elements ?? []) exported.add(e.name.text);
    }
    const walk = (node) => {
      for (const name of declarations(node)) nested.add(name);
      ts.forEachChild(node, walk);
    };
    ts.forEachChild(statement, walk);
  }
  return { declared, exported, imported, nested };
}

// ---------------------------------------------------------------------------
// 2. The program
// ---------------------------------------------------------------------------

/** A compiler host that serves the examples from memory and our packages from `src`. */
function createHost(packages, virtual) {
  const host = ts.createCompilerHost(COMPILER_OPTIONS, true);
  host.getCurrentDirectory = () => REPO_ROOT;
  const parsed = new Map();
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (file) => virtual.has(file) || fileExists(file);
  host.readFile = (file) => virtual.get(file) ?? readFile(file);
  host.getSourceFile = (file, languageVersion) => {
    if (virtual.has(file)) {
      return ts.createSourceFile(file, virtual.get(file), languageVersion, true);
    }
    if (!parsed.has(file)) parsed.set(file, getSourceFile(file, languageVersion));
    return parsed.get(file);
  };

  const entries = new Map();
  const entrySource = (spec) => {
    if (!entries.has(spec)) {
      const { name, subpath } = splitSpecifier(spec);
      const pkg = packages.get(name);
      const target = pkg && resolveSubpath(pkg, subpath).target;
      entries.set(spec, (target && distTargetToSource(pkg, target)) || null);
    }
    return entries.get(spec);
  };
  const resolutionCache = ts.createModuleResolutionCache(REPO_ROOT, (f) => f, COMPILER_OPTIONS);
  host.resolveModuleNameLiterals = (literals, containingFile) =>
    literals.map(({ text }) => {
      if (packages.has(splitSpecifier(text).name)) {
        const file = entrySource(text);
        return {
          resolvedModule: file
            ? {
                resolvedFileName: file,
                extension: path.extname(file),
                isExternalLibraryImport: false,
              }
            : undefined,
        };
      }
      return ts.resolveModuleName(text, containingFile, COMPILER_OPTIONS, host, resolutionCache);
    });
  return host;
}

/** Follow an import or re-export to the symbol it stands for. */
function unalias(checker, symbol) {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/**
 * Every name our packages publish: name -> `[{ pkg, spec, symbol }]`, a package's
 * root entry point first. Also the entry points themselves, for the caller to
 * check that there are any.
 */
function publishedNames(program, packages, entryFiles) {
  const checker = program.getTypeChecker();
  const names = new Map();
  for (const { pkg, spec, file } of entryFiles) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(file));
    if (!module) continue;
    for (const symbol of checker.getExportsOfModule(module)) {
      if (symbol.name === 'default') continue;
      if (!names.has(symbol.name)) names.set(symbol.name, []);
      names.get(symbol.name).push({ pkg, spec, symbol: unalias(checker, symbol) });
    }
  }
  return names;
}

function entryPoints(packages) {
  const entries = [];
  for (const [name, pkg] of packages) {
    const subpaths = Object.keys(pkg.json.exports ?? {}).filter((k) => k.startsWith('.'));
    for (const subpath of subpaths.sort((a, b) => a.length - b.length)) {
      const file = distTargetToSource(pkg, resolveSubpath(pkg, subpath).target);
      if (file) entries.push({ pkg: name, spec: name + subpath.slice(1), file });
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// 3. The names a fragment leaves out
// ---------------------------------------------------------------------------

/** The packages (and exact entry points) of ours that a page imports from. */
function importedByPage(page, packages) {
  const specs = new Set();
  const names = new Set();
  for (const example of page.examples) {
    for (const { spec } of example.provides.imported.values()) {
      const { name } = splitSpecifier(spec);
      if (!packages.has(name)) continue;
      specs.add(spec);
      names.add(name);
    }
  }
  return { specs, names };
}

const isNativeEntry = (spec) => /^@qontinui\/ui-bridge(-|\/)native(\/|$)/.test(spec);

/**
 * Is the page about React Native? It is when it sits in a `native` folder of ours,
 * or imports React Native or one of our native entry points. A page that also
 * imports our web entry points is about both, and its browser globals are real.
 */
function isReactNativePage(page, packages) {
  if (/[\\/](ui-bridge-)?native[\\/]/.test(rel(page.file))) return true;
  const specs = page.examples.flatMap((e) => [...e.provides.imported.values()].map((i) => i.spec));
  const isNative = (spec) => /^(react-native|expo)([-/]|$)/.test(spec) || isNativeEntry(spec);
  const isWeb = (spec) => packages.has(splitSpecifier(spec).name) && !isNative(spec);
  return specs.some(isNative) && !specs.some(isWeb);
}

/**
 * Where a name that `example` leaves out comes from: `{ import }`, `{ unknown:
 * reason }` where our packages do not decide it, `{ unreachable: reason }` where the
 * page declares it out of reach, or null when nobody provides it.
 */
function provideName(name, example, page, published, packages) {
  // 1. The page. The nearest example above is what a reader has in mind; then the
  // nearest below. A relative import is a file of the reader's app, which has no
  // type here, so it counts only when nothing on the page is better.
  const at = page.examples.indexOf(example);
  const others = [...page.examples.slice(0, at).reverse(), ...page.examples.slice(at + 1)];
  for (const other of others) {
    if (other.provides.declared.has(name)) {
      return { import: `import { ${name} } from ${JSON.stringify(other.module)};` };
    }
    const imported = other.provides.imported.get(name);
    if (imported && !isRelative(imported.spec)) {
      return { import: `import ${imported.clause} from ${JSON.stringify(imported.spec)};` };
    }
  }
  if (page.own?.exports.has(name)) {
    return { import: `import { ${name} } from ${JSON.stringify(page.own.module)};` };
  }
  if (others.some((o) => o.provides.imported.has(name) || o.provides.nested.has(name))) {
    return {
      unreachable: `\`${name}\` is declared on this page where the example cannot reach it`,
    };
  }

  // 2. Our packages.
  let candidates = published.get(name) ?? [];
  if (!candidates.length) return null;
  const several = () => new Set(candidates.map((c) => c.symbol)).size > 1;
  const narrow = (keep) => {
    const kept = candidates.filter(keep);
    if (kept.length) candidates = kept;
  };
  if (several()) {
    const native = isReactNativePage(page, packages);
    narrow((c) => isNativeEntry(c.spec) === native);
  }
  if (several()) {
    const used = importedByPage(page, packages);
    narrow((c) => used.names.has(c.pkg));
    if (several()) narrow((c) => c.pkg === page.pkg);
    // Two entry points of ONE package: the one the page uses, then its root.
    if (several() && new Set(candidates.map((c) => c.pkg)).size === 1) {
      narrow((c) => used.specs.has(c.spec));
      if (several()) narrow((c) => c.spec === c.pkg);
    }
  }
  if (several()) {
    const from = [...new Set(candidates.map((c) => c.spec))].join(', ');
    return { unknown: `\`${name}\` is exported by ${from}, and the page does not say which` };
  }
  return { import: `import { ${name} } from ${JSON.stringify(candidates[0].spec)};` };
}

/** Is `node` a name that is looked up in scope, not one after a dot or a key? */
function isReference(node) {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isQualifiedName(parent)) return parent.left === node;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isJsxAttribute(parent) || ts.isImportSpecifier(parent)) return false;
  if (ts.isExportSpecifier(parent) || ts.isLabeledStatement(parent)) return false;
  return !(ts.isNamedDeclaration?.(parent) ?? 'name' in parent) || parent.name !== node;
}

/**
 * Would this gate judge a member here if `node`, a name without a declaration, had
 * a type? It would in
 *
 *   x.a   x().a   const { a } = x()   const { a } = x() ?? {}   const v = x()
 *   const [v] = x()   where the example then uses a member of `v`
 *   x({ a: 1 })   <x a={1} />   and with `x` as a type.
 *
 * It would not in `x(1);`, `<x>…</x>` or `onPress={x}`. Rarer forms are not listed
 * (`b = x(); b.a`): their uses count only as having no known type.
 */
function hidesMembers(node, sf, seen = new Set()) {
  if (ts.isTypeReferenceNode(node.parent) || ts.isQualifiedName(node.parent)) return true;
  if (ts.isJsxOpeningElement(node.parent) || ts.isJsxSelfClosingElement(node.parent)) {
    return node.parent.attributes.properties.length > 0;
  }
  const isKeyed = (a) => ts.isObjectLiteralExpression(a) && a.properties.length > 0;
  let value = node;
  for (;;) {
    const { parent } = value;
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.expression === value
    ) {
      if (parent.arguments?.some(isKeyed)) return true;
    } else if (
      !ts.isAwaitExpression(parent) &&
      !ts.isParenthesizedExpression(parent) &&
      !ts.isNonNullExpression(parent) &&
      !(ts.isBinaryExpression(parent) && FALLBACK_OPERATORS.has(parent.operatorToken.kind))
    ) {
      break;
    }
    value = parent;
  }
  const { parent } = value;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
    return parent.expression === value;
  }
  if (!ts.isVariableDeclaration(parent) || parent.initializer !== value) return false;
  if (!ts.isArrayBindingPattern(parent.name)) return true;
  if (parent.name.elements.some((e) => e.name && ts.isObjectBindingPattern(e.name))) return true;
  const names = new Set(bindingNames(parent.name).filter((name) => !seen.has(name)));
  for (const name of names) seen.add(name);
  const usesMember = (n) =>
    (ts.isIdentifier(n) && names.has(n.text) && isReference(n) && hidesMembers(n, sf, seen)) ||
    ts.forEachChild(n, usesMember) ||
    false;
  return usesMember(sf);
}

/** `x() ?? {}` and `x() || {}` are what `x()` is. */
const FALLBACK_OPERATORS = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
]);

/** The names one example uses and does not provide, and what they resolve to today. */
function missingNames(program, sf) {
  const checker = program.getTypeChecker();
  const unresolved = new Set();
  for (const d of program.getSemanticDiagnostics(sf)) {
    if (!NAME_ERRORS.has(d.code)) continue;
    const name = sf.text.slice(d.start, d.start + d.length);
    if (/^[A-Za-z_$][\w$]*$/.test(name)) unresolved.add(name);
  }
  // A name that resolves to a global is a candidate too: the page may declare its
  // own `Notification`, and on a React Native page the DOM's is not there.
  const globals = new Map();
  const hiding = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node) && isReference(node)) {
      if (hidesMembers(node, sf)) hiding.add(node.text);
    }
    if (ts.isIdentifier(node) && isReference(node) && !unresolved.has(node.text)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const declarations = symbol?.declarations ?? [];
      if (declarations.length && !declarations.some((d) => d.getSourceFile() === sf)) {
        // @types/node adds an `interface Crypto` to the DOM's, which gives it no
        // value: a global is the browser's when what can be CALLED is.
        const isType = (d) => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d);
        const values = declarations.filter((d) => !isType(d));
        globals.set(
          node.text,
          (values.length ? values : declarations).every((d) =>
            path.basename(d.getSourceFile().fileName).startsWith('lib.dom.')
          )
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { unresolved, globals, hiding };
}

// ---------------------------------------------------------------------------
// 4. Findings, and what could not be judged
// ---------------------------------------------------------------------------

function chainOf(messageText, code) {
  if (typeof messageText === 'string') return [{ code, text: messageText }];
  const out = [];
  const walk = (link) => {
    out.push({ code: link.code, text: link.messageText });
    for (const next of link.next ?? []) walk(next);
  };
  walk(messageText);
  return out;
}

/**
 * Types that state no members, so that none can be missing. They stand where a
 * fragment leaves out a type: `useState([])` holds `never`s, `useState(null)` and
 * `useRef(null)` narrow to `never`, `useState({})` is `{}`, and a handler that
 * takes `unknown` says nothing about its argument.
 */
const STATES_NO_MEMBERS = new Set(['any', 'unknown', 'never', '{}']);
const ON_NO_MEMBERS = / (on|in) type '(unknown|never|\{\})'\./;

/** The message of a "this member does not exist" error, or null for any other. */
function memberError(diagnostic) {
  const chain = chainOf(diagnostic.messageText, diagnostic.code);
  const { code, file, start } = diagnostic;
  if (!MEMBER_ERRORS.has(code) && code !== NOT_ASSIGNABLE && code !== NOT_AN_INDEX) return null;
  if (EXPORT_ERRORS.has(code) && !/\.\s*$/.test(file.text.slice(0, start))) return null;
  const text = chain.find((link) => MEMBER_ERRORS.has(link.code))?.text;
  return text && !ON_NO_MEMBERS.test(text) ? text : null;
}

/**
 * Where a js example uses a member it gave its own object: `const o = { x: 1 };
 * o.y = 2;` is how JavaScript adds `y`, and TypeScript allows it only on an empty
 * `{}`. Returns the positions of such uses. An object of any other type, ours
 * included, is not the example's to extend.
 */
function addedMembers(program, sf) {
  const checker = program.getTypeChecker();
  const uses = [];
  const added = new Map();
  const record = (owner, name, at, isAssigned) => {
    const literal = checker.getTypeAtLocation(owner).symbol?.declarations?.[0];
    if (!literal || !ts.isObjectLiteralExpression(literal) || literal.getSourceFile() !== sf)
      return;
    uses.push({ literal, name, start: at.getStart(sf) });
    if (!isAssigned) return;
    if (!added.has(literal)) added.set(literal, new Set());
    added.get(literal).add(name);
  };
  const visit = (node) => {
    const isAssigned =
      ts.isBinaryExpression(node.parent ?? node) &&
      node.parent?.left === node &&
      node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    if (ts.isPropertyAccessExpression(node)) {
      record(node.expression, node.name.text, node.name, isAssigned);
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression)
    ) {
      record(node.expression, node.argumentExpression.text, node, isAssigned);
    } else if (ts.isObjectBindingPattern(node)) {
      for (const e of node.elements) {
        const key = e.propertyName ?? e.name;
        if (ts.isIdentifier(key)) record(node, key.text, key, false);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return new Set(uses.filter((u) => added.get(u.literal)?.has(u.name)).map((u) => u.start));
}

/**
 * Every member use of an example: `{ known, ours }`.
 *
 * `known` is false where the owner is `any` or another type that states
 * no members, which is where this gate is blind.
 * `ours` is true where the member is declared in one of our packages.
 */
function memberUses(program, sf, isOurs) {
  const checker = program.getTypeChecker();
  const uses = [];
  const record = (ownerType, name) => {
    if (!ownerType) return;
    const owner = checker.getNonNullableType(ownerType);
    const known = !STATES_NO_MEMBERS.has(checker.typeToString(owner));
    const property = known && checker.getPropertyOfType(owner, name);
    const files = (property?.declarations ?? []).map((d) => d.getSourceFile().fileName);
    uses.push({ known, ours: files.some(isOurs) });
  };
  const keyOf = (name) =>
    name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : null;
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      record(checker.getTypeAtLocation(node.expression), node.name.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression)
    ) {
      record(checker.getTypeAtLocation(node.expression), node.argumentExpression.text);
    } else if (ts.isObjectBindingPattern(node)) {
      const owner = checker.getTypeAtLocation(node);
      for (const e of node.elements) {
        const key = e.dotDotDotToken ? null : keyOf(e.propertyName ?? e.name);
        if (key) record(owner, key);
      }
    } else if (ts.isObjectLiteralExpression(node) || ts.isJsxAttributes(node)) {
      const owner = checker.getContextualType(node);
      for (const p of node.properties) {
        const key = keyOf(p.name);
        if (key) record(owner, key);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return uses;
}

/** Names an example imports from our packages (itself or by step 3) that are `any`. */
function untypedImports(program, sf, packages) {
  const checker = program.getTypeChecker();
  const untyped = [];
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const spec = statement.moduleSpecifier.text;
    if (!packages.has(splitSpecifier(spec).name)) continue;
    const bindings = statement.importClause?.namedBindings;
    for (const e of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) {
      const symbol = unalias(checker, checker.getSymbolAtLocation(e.name));
      const isValue = symbol.flags & ts.SymbolFlags.Value;
      const type = isValue
        ? checker.getTypeOfSymbolAtLocation(symbol, sf)
        : checker.getDeclaredTypeOfSymbol(symbol);
      if (type.flags & ts.TypeFlags.Any)
        untyped.push(`\`${e.name.text}\` from ${spec} has no type`);
    }
  }
  return untyped;
}

/**
 * Judge documents.
 *
 * @param documents `[{ file, blocks, text? }]`. `file` is absolute; `text` is given
 *   for a source file, whose comments the blocks come from.
 * @param packages  workspace packages, as readWorkspacePackages returns them
 * @returns `{ findings: [{ file, line, message }], examples: [{ file, line, status,
 *   reasons, members }], members: { known, blind }, provided }`, where `status` is `judged`,
 *   `not-judged` or `nothing-to-judge`
 */
function checkMembers(documents, packages) {
  const virtual = new Map([[AMBIENT_FILE, AMBIENT]]);
  const pages = [];
  documents.forEach((document, d) => {
    const examples = examplesOf(document.blocks);
    if (!examples.length) return;
    const owner = [...packages].find(([, p]) => document.file.startsWith(p.dir + path.sep));
    // An example in a source comment sits beside its source, so that `./x` in it
    // means what it means there. One on a page sits where it finds the packages
    // installed for that page, under a name no relative import of it can hit.
    const isSource = document.text !== undefined;
    const dir = isSource ? path.dirname(document.file) : (owner?.[1].dir ?? REPO_ROOT);
    const page = { file: document.file, pkg: owner?.[0] ?? null, examples: [], own: null };
    examples.forEach((example, e) => {
      const module = `./__docs-member-${d}-${e}__`;
      const file = path.join(dir, module + extensionFor(example));
      const sf = ts.createSourceFile(file, example.code, ts.ScriptTarget.Latest, true);
      const names = provides(sf);
      // On a line of its own AFTER the example: the example's lines keep their
      // numbers, and an import is in scope wherever it stands. Exporting what the
      // example declares is how another example of the page gets at it, and makes
      // the file a module, so that two examples do not share their names.
      const rest = [...names.declared].filter((n) => !names.exported.has(n));
      // `@ts-ignore` and its kin silence TypeScript. They do not silence this gate.
      const code = example.code.replace(/@ts-(?=ignore|expect-error|nocheck)/g, '@xx-');
      const text = `${code}\nexport { ${rest.join(', ')} };\n`;
      virtual.set(file, text);
      page.examples.push({ ...example, file, module, provides: names, text, reasons: [] });
    });
    if (isSource) {
      const { name } = path.parse(document.file);
      const { exported } = provides(
        ts.createSourceFile(document.file, document.text, ts.ScriptTarget.Latest, true)
      );
      page.own = { module: `./${name}`, exports: exported };
    }
    pages.push(page);
  });

  const entryFiles = entryPoints(packages);
  const host = createHost(packages, virtual);
  const rootNames = [...virtual.keys(), ...entryFiles.map((e) => e.file)];
  const build = (oldProgram) =>
    ts.createProgram({ rootNames, options: COMPILER_OPTIONS, host, oldProgram });

  // First program: which names does each example leave out?
  const draft = build();
  const published = publishedNames(draft, packages, entryFiles);
  let provided = 0;
  for (const page of pages) {
    const native = isReactNativePage(page, packages);
    for (const example of page.examples) {
      const { unresolved, globals, hiding } = missingNames(
        draft,
        draft.getSourceFile(example.file)
      );
      const lines = [];
      const unknown = (name) => `import { ${name} } from ${JSON.stringify(UNKNOWN_MODULE)};`;
      for (const name of unresolved) {
        const from = provideName(name, example, page, published, packages);
        if (from?.import) lines.push(from.import);
        else if (from?.unknown) example.reasons.push(from.unknown);
        else if (hiding.has(name)) {
          example.reasons.push(from?.unreachable ?? `\`${name}\` is declared nowhere`);
        }
      }
      for (const [name, browserOnly] of globals) {
        // For a global, only the PAGE may say otherwise; a name of ours that is
        // also a global has to be imported to be meant.
        const from = provideName(name, example, page, new Map(), packages);
        if (from?.import) lines.push(from.import);
        else if (from) {
          lines.push(unknown(name));
          if (hiding.has(name)) example.reasons.push(from.unreachable);
        } else if (native && browserOnly) {
          lines.push(unknown(name));
          example.reasons.push(`\`${name}\` is a browser global, on a React Native page`);
        }
      }
      provided += lines.length;
      virtual.set(example.file, example.text + lines.join('\n') + '\n');
    }
  }

  // Second program: judge them.
  const program = build(draft);
  const sourceDirs = [...packages.values()].map((p) => path.join(p.dir, 'src') + path.sep);
  const isOurs = (file) => !virtual.has(file) && sourceDirs.some((d) => file.startsWith(d));
  const result = { findings: [], examples: [], members: { known: 0, blind: 0 }, provided };
  for (const page of pages) {
    for (const example of page.examples) {
      const sf = program.getSourceFile(example.file);
      const ownMembers = example.js ? addedMembers(program, sf) : new Set();
      let found = 0;
      for (const d of program.getSemanticDiagnostics(sf)) {
        const message = memberError(d);
        if (!message || ownMembers.has(d.start)) continue;
        const { line } = sf.getLineAndCharacterOfPosition(d.start);
        result.findings.push({ file: page.file, line: example.line + line, message });
        found += 1;
      }
      const uses = memberUses(program, sf, isOurs);
      const known = uses.filter((u) => u.known).length;
      result.members.known += known;
      result.members.blind += uses.length - known;
      const reasons = [...example.reasons, ...untypedImports(program, sf, packages)];
      let status = 'nothing-to-judge';
      if (reasons.length) status = 'not-judged';
      else if (found || uses.some((u) => u.ours)) status = 'judged';
      const members = { known, blind: uses.length - known };
      result.examples.push({ file: page.file, line: example.line, status, reasons, members });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 5. The command
// ---------------------------------------------------------------------------

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

/** Every .md/.mdx under `root`, from the disk: `--docs-root` names no checkout. */
function markdownUnder(root) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.mdx?$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();
}

function repositoryDocuments() {
  const { files, unusable } = docFiles();
  if (unusable.length) {
    fail(
      'docs:check-members cannot read every documentation surface:\n' +
        unusable.map((u) => `   - ${u.at} ${u.why}. ${u.fix}`).join('\n')
    );
  }
  const sources = trackedSources().map((f) => path.join(REPO_ROOT, f));
  return [
    ...files.map((file) => ({ file, blocks: extractCodeBlocks(fs.readFileSync(file, 'utf8')) })),
    ...sources.map((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return { file, text, blocks: extractCommentCodeBlocks(file, text) };
    }),
  ];
}

function main() {
  const verbose = process.argv.includes('--verbose');
  const flag = process.argv.indexOf('--docs-root');
  let documents;
  let show = rel;
  if (flag === -1) {
    documents = repositoryDocuments();
  } else {
    const given = process.argv[flag + 1];
    if (!given || given.startsWith('--')) fail('--docs-root requires a directory', 2);
    const root = path.resolve(given);
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      fail(`--docs-root: ${root} is not a directory`, 2);
    }
    documents = markdownUnder(root).map((file) => ({
      file,
      blocks: extractCodeBlocks(fs.readFileSync(file, 'utf8')),
    }));
    show = (file) => path.relative(root, file).replace(/\\/g, '/');
  }

  // Without React's types every component and hook result is `any`, and the check
  // would pass for want of anything to compare with.
  if (!fs.existsSync(path.join(REPO_ROOT, 'node_modules', '@types', 'react'))) {
    fail('docs:check-members needs the root packages installed. Run `npm ci` first.');
  }

  const packages = readWorkspacePackages();
  const { findings, examples, members, provided } = checkMembers(documents, packages);
  const count = (status) => examples.filter((e) => e.status === status).length;
  const inSources = examples.filter((e) => !/\.mdx?$/.test(e.file)).length;

  if (!findings.length && !count('judged')) {
    fail(
      `docs:check-members judged none of ${examples.length} example(s). Either there is nothing ` +
        'to read or our types no longer resolve; neither is a pass.'
    );
  }

  const notJudged = examples.filter((e) => e.status === 'not-judged');
  if (verbose) {
    for (const e of notJudged) {
      process.stdout.write(
        `  not fully judged  ${show(e.file)}:${e.line}  ${e.reasons.join('; ')}\n`
      );
    }
  }

  const summary =
    `${examples.length} example(s), ${examples.length - inSources} in Markdown and ${inSources} in ` +
    `source comments: ${count('judged')} judged, ${notJudged.length} not fully judged` +
    `${notJudged.length && !verbose ? ' (--verbose names them)' : ''}, ` +
    `${count('nothing-to-judge')} use no member of our packages. ` +
    `${members.known} member use(s) had a known type, ${members.blind} had none. ` +
    `${provided} left-out name(s) were supplied.\n`;

  if (findings.length) {
    process.stderr.write(`Documentation member check FAILED (${findings.length}):\n\n`);
    for (const f of findings) {
      process.stderr.write(
        `  ${show(f.file)}:${f.line}\n    ${f.message.replaceAll(REPO_ROOT + '/', '')}\n\n`
      );
    }
    process.stderr.write(
      'A reader who copies such an example gets `undefined`, or a type error. Read the source\n' +
        'behind the import and correct the example. If the finding itself is wrong, correct\n' +
        'scripts/check-docs-members.cjs; there is no list to waive it with.\n\n'
    );
    process.stderr.write(summary);
    process.exit(1);
  }
  process.stdout.write(`docs:check-members OK — ${summary}`);
}

// Same split and same guard as check-docs-symbols.cjs: importing this file runs
// nothing, and running it without noticing must not exit 0.
const isEntry = require.main === module;
if (!isEntry && process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  throw new Error(
    `check-docs-members.cjs was invoked as ${JSON.stringify(process.argv[1])} but did not ` +
      'detect itself as the entry module. Refusing to exit 0 without running the check.'
  );
}

module.exports = { checkMembers };

if (isEntry) main();

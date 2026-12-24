#!/usr/bin/env node
/**
 * Tests for scripts/check-docs-members.cjs.
 *
 * A regression in that gate does not turn it red, it turns it QUIET: an example
 * whose names lose their types is judged as `any`, and `any` has every member. So
 * each way an example can get a type is pinned here with a member that does not
 * exist, planted where it has to be found, and each way it must NOT get one with
 * a page that has to stay clean.
 *
 * The packages are fixtures. The documents stand at the repository root, so that
 * React resolves as it does for the real docs. All of them are judged in one
 * program, because starting one is the slow part.
 *
 * Usage:  node scripts/check-docs-members.test.cjs
 * Exit:   0 all passed / 1 one or more failed
 */

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checkMembers } = require('./check-docs-members.cjs');
const { extractCodeBlocks, extractCommentCodeBlocks } = require('./check-docs-symbols.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const GATE = path.join(__dirname, 'check-docs-members.cjs');

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL ${name}\n       ${e.message.split('\n').slice(0, 6).join('\n       ')}`);
  }
}

// ---------------------------------------------------------------------------
// Fixture packages
// ---------------------------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uib-docmem-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

function fixturePackage(name, files) {
  const dir = path.join(tmp, name.split('/')[1]);
  for (const [file, body] of Object.entries(files)) {
    const at = path.join(dir, 'src', file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, body);
  }
  const json = { name, exports: { '.': './dist/index.js' } };
  return [name, { dir, json }];
}

const WIDGET = [
  '/**',
  ' * @example',
  ' * ```ts',
  ' * const w = makeWidget();',
  ' * w.start();',
  ' * w.explode();',
  ' * internalOnly().nope;',
  ' * ```',
  ' */',
  'export function makeWidget(): { start(): void } { return { start() {} }; }',
  'export function internalOnly(): { yes: 1 } { return { yes: 1 }; }',
].join('\n');

const packages = new Map([
  fixturePackage('@qontinui/ui-bridge', {
    'index.ts': [
      "import { gone } from 'a-package-that-is-not-installed';",
      'export interface Bridge { elements: string[]; run(id: string): void }',
      'export function useBridge(): Bridge { return null!; }',
      'export function usePage(context: { name: string; section?: string }): void {}',
      'export function Panel(props: { title: string }) { return null; }',
      'export interface LogEntry { id: string }',
      'export function useShared(): { web: true } { return null!; }',
      'export function serve(): { inApp: true } { return null!; }',
      'export const untyped = gone;',
      "export { makeWidget } from './widget';",
    ].join('\n'),
    'widget.ts': WIDGET,
  }),
  fixturePackage('@qontinui/ui-bridge-server', {
    'index.ts': 'export function serve(): { standalone: true } { return null!; }',
  }),
  fixturePackage('@qontinui/ui-bridge-native', {
    'index.ts': 'export function useShared(): { native: true } { return null!; }',
  }),
]);

// ---------------------------------------------------------------------------
// Fixture pages
// ---------------------------------------------------------------------------

const documents = [];
const fence = (code, lang = 'tsx') => ['```' + lang, ...code, '```'];
/** A page whose text is the given fences, one blank line between them. */
function page(name, ...fences) {
  const text = fences.flatMap((f) => [...f, '']).join('\n');
  documents.push({ file: path.join(REPO_ROOT, name), blocks: extractCodeBlocks(text) });
}

page(
  'with-import.md',
  fence([
    "import { useBridge } from '@qontinui/ui-bridge';",
    'const bridge = useBridge();',
    'bridge.elements;',
    'bridge.renderLog;',
  ])
);
page('without-import.md', fence(['const { elements, renderLog } = useBridge();']));
page('literal.md', fence(["usePage({ name: 'a', route: '/a' });"]));
page('jsx.md', fence(['const p = <Panel title="a" colour="red" />;']));
page('clean.md', fence(["const p = <Panel title='a' />;", "useBridge().run('a');"]));
page('incomplete.md', fence(['useBridge().run(1, 2);', 'notDeclaredAnywhere.x;', '...']));
page('renamed.md', fence(['const { elements } = useBridgeRenamed();', 'elements.nope;']));
page(
  'helper.md',
  fence(["useBridge().run('a');", 'handleSubmit();', 'const p = <Panel title={label} />;'])
);
page('unknown-owner.md', fence(['const f = (v: unknown) => { const { a } = v; };']));
page(
  'hidden-members.md',
  fence(['const p = <PanelRenamed titel="a">x</PanelRenamed>;']),
  fence(["usePageRenamed({ name: 'a', route: '/a' });"]),
  fence(['const [items] = useListRenamed();', 'items.nope;']),
  fence(['const { a } = useBridgeRenamed() ?? {};']),
  fence(['const { a } = useBridgeRenamed() || {};'])
);
page(
  'nothing-hidden.md',
  fence(['const p = <Wrapper><button onClick={handleClick} /></Wrapper>;']),
  fence(['const [value, setValue] = useValue();', 'setValue(value);'])
);
// What React's hooks hold when a fragment leaves out the type argument.
const hooks = "import { useRef, useState } from 'react';";
page(
  'state-array.md',
  fence([hooks, 'const [items] = useState([]);', 'items.map((i) => i.name);'])
);
page('state-null.md', fence([hooks, 'const [user] = useState(null);', 'user && user.name;']));
page('ref-null.md', fence([hooks, 'const ref = useRef(null);', 'ref.current?.focus();']));
page('state-object.md', fence([hooks, 'const [form] = useState({});', 'form.email;']));
page('string-key.md', fence(['const b = useBridge();', "b['elements'];", "b['renderLog'];"]));
page('dynamic-key.md', fence(['const b = useBridge();', 'const f = (key: string) => b[key];']));
page(
  'namespace.md',
  fence([
    "import * as ub from '@qontinui/ui-bridge';",
    'let a!: ub.Bridge;',
    'let b!: ub.NopeType;',
  ])
);
// A wrong name in the import itself is check-docs-symbols.cjs's to report.
page('wrong-import.md', fence(["import { Brigde } from '@qontinui/ui-bridge';"]));
page('ts-ignore.md', fence(['// @ts-ignore', 'useBridge().renderLog;']));
page('vite.md', fence(['const on = import.meta.env.DEV && import.meta.nope;']));
page('js.md', fence(['const o = {};', 'o.added = 1;', 'useBridge().nope;'], 'js'));
page(
  'js-own-object.md',
  fence(['const o = { x: 1 };', 'o.y = 2;', "o['z'] = 3;", 'o.y; o.nope;'], 'js'),
  fence(['const b = useBridge();', 'b.y = 2;', "b['z'] = 3;"], 'js'),
  fence(['const o = { x: 1 };', 'o.y = 2;'], 'ts')
);
page('vue.md', fence(['<template/>', '<script>', 'useBridge().nope;', '</script>'], 'vue'));
page('other-language.md', fence(['useBridge().nope;'], 'python'));

// The page's own type has the name of a published one, and a member of its own.
page(
  'own-type.md',
  fence(['export interface LogEntry { id: string; source: string }']),
  fence(["const entry: LogEntry = { id: '1', source: 'x' };", 'entry.nope;'])
);
// The same with a browser global.
page(
  'own-global.md',
  fence(['interface Crypto { mine: 1 }']),
  fence(['let c!: Crypto;', 'c.mine;'])
);
// A value another example made, and the nearest one above when two did.
page(
  'earlier-value.md',
  fence(['const thing = useBridge();']),
  fence(['const thing = makeWidget();']),
  fence(['thing.start();', 'thing.elements;'])
);
// Declared inside a function elsewhere on the page: not ours, and not reachable.
page(
  'nested.md',
  fence(['function f() { const useBridge = () => ({ mine: 1 }); }']),
  fence(['useBridge().mine;'])
);

// Two web packages export `serve`, with different members.
page('serve-undecided.md', fence(['serve().inApp;', 'serve().standalone;', 'serve().nope;']));
page(
  'serve-server.md',
  fence(["import * as server from '@qontinui/ui-bridge-server';"]),
  fence(['serve().standalone;', 'serve().inApp;'])
);
// The web and the native package both export `useShared`.
page('shared-no-import.md', fence(['useShared().web;', 'useShared().native;']));
page(
  'shared-react-native.md',
  fence(["import { View } from 'react-native';"]),
  fence(['useShared().native;', 'useShared().web;'])
);
page(
  path.relative(REPO_ROOT, path.join(tmp, 'ui-bridge-native', 'README.md')),
  fence(['useShared().native;', 'useShared().web;'])
);

// The library `Crypto` of a React Native app is not the browser's.
page(
  'native-global.md',
  fence(["import { View } from 'react-native';", 'Crypto.getRandomBytes(1);'])
);
page('web-global.md', fence(['Crypto.getRandomBytes(1);']));

page('no-type.md', fence(["import { untyped } from '@qontinui/ui-bridge';", 'untyped.anything;']));

const widget = path.join(tmp, 'ui-bridge', 'src', 'widget.ts');
documents.push({ file: widget, text: WIDGET, blocks: extractCommentCodeBlocks(widget, WIDGET) });

const result = checkMembers(documents, packages);

/** The findings of one document, as `line: member`. */
function found(name) {
  const file = path.resolve(REPO_ROOT, name);
  return result.findings
    .filter((f) => f.file === file)
    .map((f) => `${f.line}: ${f.message.match(/'([^']+)'(?= does not exist|\.)/)[1]}`);
}
const statuses = (name) =>
  result.examples.filter((e) => e.file === path.resolve(REPO_ROOT, name)).map((e) => e.status);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('a wrong member is found in an example with an import, on its line', () => {
  assert.deepEqual(found('with-import.md'), ['5: renderLog']);
  assert.deepEqual(statuses('with-import.md'), ['judged']);
});

test('a wrong member is found in an example without an import', () => {
  assert.deepEqual(found('without-import.md'), ['2: renderLog']);
  assert.deepEqual(statuses('without-import.md'), ['judged']);
});

test('a wrong key of an object literal is found', () => {
  assert.deepEqual(found('literal.md'), ['2: route']);
});

test('a wrong JSX prop is found', () => {
  assert.deepEqual(found('jsx.md'), ['2: colour']);
});

test('a correct example has no finding and counts as judged', () => {
  assert.deepEqual(found('clean.md'), []);
  assert.deepEqual(statuses('clean.md'), ['judged']);
});

test('wrong arguments, unknown names and unfinished code are not reported', () => {
  assert.deepEqual(found('incomplete.md'), []);
  assert.deepEqual(statuses('incomplete.md'), ['not-judged']);
});

test('members of a name declared nowhere count as not judged, never as a pass', () => {
  assert.deepEqual(found('renamed.md'), []);
  assert.deepEqual(statuses('renamed.md'), ['not-judged']);
});

test('a name declared nowhere hides props, keys, fallbacks and array elements too', () => {
  assert.deepEqual(statuses('hidden-members.md'), Array(5).fill('not-judged'));
  assert.deepEqual(statuses('nothing-hidden.md'), Array(2).fill('nothing-to-judge'));
});

test('a helper a fragment only calls or passes on hides nothing', () => {
  assert.deepEqual(statuses('helper.md'), ['judged']);
});

for (const name of ['state-array.md', 'state-null.md', 'ref-null.md', 'state-object.md']) {
  test(`a hook without a type argument states no members: ${name}`, () => {
    assert.deepEqual(found(name), []);
    assert.deepEqual(statuses(name), ['nothing-to-judge']);
    const file = path.join(REPO_ROOT, name);
    assert.ok(result.examples.find((e) => e.file === file).members.blind > 0);
  });
}

test("a wrong member written as b['x'] is found, a computed key is not judged", () => {
  assert.deepEqual(found('string-key.md'), ['4: renderLog']);
  assert.deepEqual(found('dynamic-key.md'), []);
});

test('a wrong type on a namespace import is found, a wrong import is not ours', () => {
  assert.deepEqual(found('namespace.md'), ['4: NopeType']);
  assert.deepEqual(found('wrong-import.md'), []);
});

test('@ts-ignore does not hide a wrong member', () => {
  assert.deepEqual(found('ts-ignore.md'), ['3: renderLog']);
});

test('an owner of type `unknown` has no members to be wrong about', () => {
  assert.deepEqual(found('unknown-owner.md'), []);
});

test('import.meta.env is known, and only that', () => {
  assert.deepEqual(found('vite.md'), ['2: nope']);
});

test('a js fence may add members to its own object, and is judged', () => {
  assert.deepEqual(found('js.md'), ['4: nope']);
});

test('a js fence may extend its own object, never one of ours; a ts fence neither', () => {
  assert.deepEqual(found('js-own-object.md'), ['5: nope', '10: y', '11: z', '16: y']);
});

test('the script of a vue fence is judged on its own line, another language is not', () => {
  assert.deepEqual(found('vue.md'), ['4: nope']);
  assert.deepEqual(found('other-language.md'), []);
});

test("a page's own type wins over the published one of the same name", () => {
  assert.deepEqual(found('own-type.md'), ['7: nope']);
});

test("a page's own type wins over a browser global of the same name", () => {
  assert.deepEqual(found('own-global.md'), []);
});

test('a value comes from the nearest example above that declares it', () => {
  assert.deepEqual(found('earlier-value.md'), ['11: elements']);
});

test('a name the page declares out of reach is not taken from our packages', () => {
  assert.deepEqual(found('nested.md'), []);
  assert.deepEqual(statuses('nested.md'), ['nothing-to-judge', 'not-judged']);
});

test('a name two packages export is not judged when the page decides nothing', () => {
  assert.deepEqual(found('serve-undecided.md'), []);
  assert.deepEqual(statuses('serve-undecided.md'), ['not-judged']);
});

test("a name two packages export comes from the package the page's examples import", () => {
  assert.deepEqual(found('serve-server.md'), ['7: inApp']);
});

test('a name web and native export is the web one on a page without imports', () => {
  assert.deepEqual(found('shared-no-import.md'), ['3: native']);
  assert.deepEqual(statuses('shared-no-import.md'), ['judged']);
});

test('a name web and native export is the native one on a React Native page', () => {
  assert.deepEqual(found('shared-react-native.md'), ['7: web']);
});

test('a name two packages export comes from the package whose folder holds the page', () => {
  assert.deepEqual(found(path.join(tmp, 'ui-bridge-native', 'README.md')), ['3: web']);
});

test('a browser global on a React Native page is not judged, on another page it is', () => {
  assert.deepEqual(found('native-global.md'), []);
  assert.deepEqual(statuses('native-global.md'), ['not-judged']);
  assert.deepEqual(found('web-global.md'), ['2: getRandomBytes']);
});

test('an import whose type is lost counts as not judged, never as a pass', () => {
  assert.deepEqual(statuses('no-type.md'), ['not-judged']);
  assert.ok(result.members.blind > 0);
});

test('a source comment is judged, and sees what its own file exports', () => {
  assert.deepEqual(found(widget), ['6: explode', '7: nope']);
});

// The command itself, over a page without imports that is wrong about the real packages.
test('--docs-root judges another tree, names the place and exits 1', () => {
  const docs = path.join(tmp, 'docs');
  fs.mkdirSync(path.join(docs, 'react'), { recursive: true });
  const text = ['# Page', '', ...fence(['const { renderLog } = useUIBridge();'])].join('\n');
  fs.writeFileSync(path.join(docs, 'react', 'page.md'), text);
  const run = spawnSync(process.execPath, [GATE, '--docs-root', docs], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /react\/page\.md:4\n\s+Property 'renderLog' does not exist on type 'UseUIBridgeReturn'/
  );
});

test('--docs-root over a tree with nothing to judge is a failure, not a pass', () => {
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  const run = spawnSync(process.execPath, [GATE, '--docs-root', empty], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /judged none of 0 example/);
});

test('requiring the gate does not run it', () => {
  const code = `require(${JSON.stringify(GATE)}); console.log('quiet');`;
  assert.equal(execFileSync(process.execPath, ['-e', code], { encoding: 'utf8' }).trim(), 'quiet');
});

test('argv[1] naming the gate while require.main does not is refused, loudly', () => {
  const gate = JSON.stringify(GATE);
  const code = `process.argv[1] = ${gate}; require(${gate});`;
  const run = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  assert.equal(run.status, 1, 'the guard must fail the process, not pass silently');
  assert.match(run.stderr, /Refusing to exit 0 without running the check/);
});

if (failed) {
  console.error(`\n${failed} test(s) failed.`);
  process.exit(1);
}
console.log('\ncheck-docs-members.test.cjs OK');

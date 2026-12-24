/**
 * Every name each entry exports, types included, pinned in
 * `public-surface.txt`.
 *
 * The entries are `export *` of `@qontinui/ui-bridge`, so a name dropped or
 * added there changes this package's surface with no edit here. This is where
 * that shows. Update the list on purpose: `npx vitest run public-surface -u`.
 */

import { expect, it } from 'vitest';
import ts from 'typescript';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(fileURLToPath(import.meta.url));
const ENTRIES = ['index', 'express', 'nextjs', 'standalone', 'handlers'];

it('each entry exports exactly the names public-surface.txt lists', async () => {
  const configPath = resolve(SRC, '../tsconfig.json');
  const { options } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config,
    ts.sys,
    dirname(configPath)
  );
  const files = ENTRIES.map((entry) => join(SRC, `${entry}.ts`));
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();

  const surface = files.map((file, i) => {
    const symbol = checker.getSymbolAtLocation(program.getSourceFile(file)!);
    const names = checker.getExportsOfModule(symbol!).map((s) => {
      const target = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
      return `${target.flags & ts.SymbolFlags.Value ? 'value' : 'type'} ${s.name}`;
    });
    expect(names.length).toBeGreaterThan(0);
    return [`# ${ENTRIES[i]}`, ...names.sort()].join('\n');
  });

  await expect(`${surface.join('\n\n')}\n`).toMatchFileSnapshot('./public-surface.txt');
});

it.each([
  ['index', () => import('./index')],
  ['express', () => import('./express')],
  ['nextjs', () => import('./nextjs')],
  ['standalone', () => import('./standalone')],
  ['handlers', () => import('./handlers')],
] as const)('the %s entry loads', async (_entry, load) => {
  expect(Object.keys(await load()).length).toBeGreaterThan(0);
});

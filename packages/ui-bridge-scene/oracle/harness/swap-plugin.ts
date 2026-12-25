/**
 * Mutants applied in memory, so nothing on disk changes and runs may overlap.
 *
 * - A module imported with `?self-mutant=<name>` is an oracle module with that
 *   seeded bug; its own relative imports carry the query on, so the whole copy
 *   is separate from the sound one.
 * - `SCENE_ORACLE_BRIDGE_MUTANT=<name>` breaks the bridge under test the way
 *   `scripts/mutation-check.mjs <name>` does, to measure how often fresh seeds
 *   notice (`scene-oracle.mjs detect`). A kill is proven by that script alone.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vitest/config';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = <T>(file: string): T => JSON.parse(readFileSync(resolve(PKG, file), 'utf8')) as T;
const slashed = (path: string): string => path.split('\\').join('/');

interface Site {
  file: string;
  site?: string;
  original: string;
  mutant: string;
}

function swap(code: string, { file, site, original, mutant }: Site): string {
  const lines = code.split('\n');
  const at = lines.flatMap((line, i) =>
    line.includes(original) && (!site || line.endsWith(`MUTATION-SITE: ${site}`)) ? [i] : []
  );
  if (at.length !== 1) throw new Error(`${at.length} lines of ${file} hold "${original}", not 1`);
  lines[at[0]] = lines[at[0]].replace(original, mutant);
  return lines.join('\n');
}

const QUERY = /[?&]self-mutant=([\w-]+)/;

export function swapPlugin(): Plugin {
  const self = read<Record<string, Site>>('oracle/harness/self-mutants.json');
  const name = process.env.SCENE_ORACLE_BRIDGE_MUTANT;
  const bridge = name
    ? read<Record<string, { sites: Site[] }>>('oracle/mutants.json')[name]?.sites
    : [];
  if (!bridge) throw new Error(`no oracle mutant "${name}"`);
  return {
    name: 'scene-oracle-swap',
    enforce: 'pre',
    resolveId(source, importer) {
      const carried = importer && QUERY.exec(importer)?.[1];
      if (!carried || !source.startsWith('.')) return null;
      const path = resolve(dirname(importer.split('?')[0]), source);
      const file = [path, `${path}.ts`].find((f) => existsSync(f));
      return file?.endsWith('.ts') ? `${slashed(file)}?self-mutant=${carried}` : null;
    },
    transform(code, id) {
      const path = slashed(id.split('?')[0]);
      const file = path.slice(slashed(PKG).length + 1);
      const carried = QUERY.exec(id)?.[1];
      const sites = carried ? [self[carried]] : bridge;
      if (carried && !self[carried]) throw new Error(`no self-mutant "${carried}"`);
      const mine = sites.filter((s) => s.file === file);
      return mine.length ? { code: mine.reduce(swap, code), map: null } : null;
    },
  };
}

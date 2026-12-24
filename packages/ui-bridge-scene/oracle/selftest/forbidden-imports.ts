/** What `truth/` may not import: it must not share code with what it judges. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

export const FORBIDDEN_IMPORTS: readonly RegExp[] = [
  /^three($|\/)/,
  /^@react-three\//,
  /^@qontinui\/ui-bridge(-scene)?($|\/)/,
  /(^|\/)src($|\/)/,
];

const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;

export interface ForbiddenImport {
  file: string;
  specifier: string;
}

/** Forbidden imports in every TypeScript file under `dir`. */
export function forbiddenImports(dir: string): ForbiddenImport[] {
  const found: ForbiddenImport[] = [];
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    if (!/\.[cm]?[tj]sx?$/.test(name)) continue;
    const file = resolve(dir, name);
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(SPECIFIER)) {
      // A relative specifier is judged by where it lands.
      const target = specifier.startsWith('.')
        ? relative(resolve(dir, '../..'), resolve(dirname(file), specifier))
        : specifier;
      if (FORBIDDEN_IMPORTS.some((r) => r.test(target))) found.push({ file: name, specifier });
    }
  }
  return found;
}

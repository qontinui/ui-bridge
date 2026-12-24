/**
 * What `truth/` may import, as an allow-list: its own files, `case/`, and the
 * named node builtins. It must not share code with what it judges, so anything
 * else is refused, and so is any import this scan cannot read as a literal.
 * `case/` is held to the same list, so it cannot carry an import in for `truth/`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import ts from 'typescript';

export const ALLOWED_BUILTINS: readonly string[] = ['node:crypto'];

export interface ForbiddenImport {
  file: string;
  specifier: string;
}

/** Every module specifier in a source file; `null` where it is not a literal. */
function specifiers(file: string): { text: string; literal: string | null }[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const out: { text: string; literal: string | null }[] = [];
  const add = (node: ts.Node | undefined) => {
    if (!node) return;
    out.push({
      text: node.getText(source),
      literal: ts.isStringLiteral(node) ? node.text : null,
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) add(node.expression);
    else if (ts.isImportTypeNode(node)) {
      add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]);
    } else if (ts.isIdentifier(node) && node.text === 'require') {
      out.push({ text: node.parent.getText(source), literal: null });
    } else if (ts.isMetaProperty(node)) {
      out.push({ text: node.parent.getText(source), literal: null });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** Refused imports under `<oracle>/truth` and `<oracle>/case`. */
export function forbiddenImports(oracle: string): ForbiddenImport[] {
  const roots = ['truth', 'case'].map((d) => resolve(oracle, d));
  const found: ForbiddenImport[] = [];
  for (const root of roots) {
    for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()) {
      if (!/\.[cm]?[tj]sx?$/.test(name)) continue;
      const file = resolve(root, name);
      for (const { text, literal } of specifiers(file)) {
        const allowed =
          literal !== null &&
          (ALLOWED_BUILTINS.includes(literal) ||
            (/^\.\.?\//.test(literal) &&
              roots.some((r) => resolve(dirname(file), literal).startsWith(r + sep))));
        if (!allowed) {
          found.push({
            file: `${root.slice(root.lastIndexOf(sep) + 1)}/${name}`,
            specifier: literal ?? text,
          });
        }
      }
    }
  }
  return found;
}

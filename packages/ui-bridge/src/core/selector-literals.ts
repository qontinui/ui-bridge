/**
 * `s` as the body of a CSS double-quoted string, for an attribute selector
 * such as `[data-testid="…"]`. A raw quote or backslash in a page's own id
 * makes the selector throw or match something else. Ordinary values come back
 * unchanged, unlike `CSS.escape`, which is for identifiers.
 */
export function cssStringBody(s: string): string {
  return s
    .replace(/[\\"]/g, '\\$&')
    .replace(/[\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `);
}

/** `s` as an XPath 1.0 string literal (which has no escape character). */
export function xpathLiteral(s: string): string {
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  return `concat(${s
    .split('"')
    .map((part) => `"${part}"`)
    .join(`, '"', `)})`;
}

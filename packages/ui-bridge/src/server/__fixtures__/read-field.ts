/**
 * Test-only typed reader for a field a response's declared type does not
 * carry (plan `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Some handler responses carry more at runtime than their declared `data`
 * type names (an `aiExecute` with `withDiff` answers the merged diff result).
 * A test used to read such a field through `data as unknown as { field: T }`,
 * which asserts a type nothing checked. `readField` walks the path with
 * `Reflect.get` and answers `unknown`, so the test's own `expect` is what
 * decides the value — no cast, no claim about the type.
 */

/** `value[path[0]][path[1]]…`, or `undefined` once a step is not an object. */
export function readField(value: unknown, ...path: Array<string | number>): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    const next: unknown = Reflect.get(current, key);
    current = next;
  }
  return current;
}

/**
 * Replacing a method of one of the page's own objects (`window.fetch`,
 * `XMLHttpRequest.prototype.send`, `console.error`), as the SDK's instruments for
 * requests and for the console do.
 */

/** How {@link replaceMethod}'s undo puts the original back. */
export interface PutBackOptions {
  /**
   * Put it back only while the replacement is still what the page has. A wrapper
   * the page installed on top since then is left in place, with the replacement
   * under it, rather than overwritten.
   */
  onlyIfOurs?: boolean;
}

export type PutBack = (options?: PutBackOptions) => void;

/**
 * Replace `target[key]`, and return what puts the original back.
 *
 * Throws where the page does not let it be replaced. A property that is
 * read-only or has a getter alone throws by itself, in strict code. One behind a
 * setter that ignores what it is given does not: the assignment then does
 * nothing and says nothing, and an instrument that took it for done would report
 * that the page logs no errors and makes no requests. A setter that wraps what
 * it is given did replace it.
 */
export function replaceMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  replacement: T[K]
): PutBack {
  const original = target[key];
  target[key] = replacement;
  const installed = target[key];
  if (installed === original) {
    throw new TypeError(`'${String(key)}' cannot be replaced on this page`);
  }
  return (options) => {
    if (options?.onlyIfOurs && target[key] !== installed) return;
    target[key] = original;
  };
}

/**
 * Put back what {@link replaceMethod} replaced, newest first, and take it off the
 * list. One whose write throws does not stop the others and stays on the list, for
 * another try; the first such error is thrown at the end. Where the page ignores
 * the write instead, the replacement stays in place and nothing says so.
 */
export function putBackMethods(undo: PutBack[], options?: PutBackOptions): void {
  const failures: unknown[] = [];
  for (const putBack of undo.splice(0).reverse()) {
    try {
      putBack(options);
    } catch (error) {
      undo.unshift(putBack);
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}

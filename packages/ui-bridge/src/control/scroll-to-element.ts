/**
 * The `toElement` lookup of the `scroll` action, shared by both SDK doors:
 * the HTTP executor (`DefaultActionExecutor.performScroll`) and the React
 * relay (`executeCommand('executeElementAction', …)`).
 *
 * `toElement` is a CSS selector the caller sent. `document.querySelector`
 * throws a `SyntaxError` on one that is not valid (`"#"`, `"div["`), which
 * reached each door's outer catch: the executor answered the browser's own
 * text and the relay answered `ACTION_REJECTED` "Action failed: …". Both now
 * refuse it with one message, as they refuse a selector that matches nothing.
 */

/** The element `selector` matches, or why `scroll` refuses it. */
export type ScrollTargetLookup = { ok: true; target: HTMLElement } | { ok: false; message: string };

/** Finds the element a `scroll`'s `toElement` names. Never throws. */
export function findScrollToElement(selector: string): ScrollTargetLookup {
  let target: HTMLElement | null;
  try {
    target = document.querySelector<HTMLElement>(selector);
  } catch {
    return { ok: false, message: `scroll toElement: "${selector}" is not a valid CSS selector` };
  }
  if (!target) return { ok: false, message: `scroll toElement: no element matches "${selector}"` };
  return { ok: true, target };
}

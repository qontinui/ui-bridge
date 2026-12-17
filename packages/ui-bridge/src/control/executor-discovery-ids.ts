/**
 * Action executor — the discovery ids
 *
 * The ids `find()` / `discover()` hand out for elements the registry does not
 * hold, and the nodes they name. `./executor-find` writes them on a scan;
 * `./executor-element-action` reads them to resolve an action's target and to
 * tell a stale id from one that was never handed out. A class of its own, so
 * the action path does not depend on the find path. Moved out of
 * `DefaultActionExecutor` unchanged (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 11a).
 */

import { readAriaLabelAttr, readTitleAttr } from '../core/a11y';
import { isContentRedacted, readScrubbedText } from '../core/redaction';

/**
 * How many ids a discovery-cache clear remembers for the stale-id answer
 * (`DiscoveryIds.droppedDiscoveryIds`): the most recent 1,000.
 */
const MAX_DROPPED_DISCOVERY_IDS = 1000;

/** The discovery cache and the ids it dropped, owned by one executor. */
export class DiscoveryIds {
  /**
   * Cache of DOM elements found during discover/find that aren't in the
   * registry.  Keyed by the deterministic ID returned to the caller so that
   * a subsequent executeAction(id, …) can resolve the same element.
   * Cleared only by a find that runs the DOM scan, the only thing that
   * refills it; bounded by `maxDiscoveryCacheSize`.
   */
  private discoveryCache = new Map<string, HTMLElement | SVGElement>();
  /**
   * The ids the discovery cache dropped — by a scanning find's clear or by
   * eviction — and no scan has handed out since, most recent last, bounded by
   * {@link MAX_DROPPED_DISCOVERY_IDS}. A miss on one is the stale reference it
   * is (`UB-STALE-ELEMENT`), not an id that was "never registered".
   */
  private droppedDiscoveryIds = new Set<string>();

  constructor(private readonly maxDiscoveryCacheSize: number) {}

  /** The node a discovered id names, connected or not. */
  get(id: string): HTMLElement | SVGElement | undefined {
    return this.discoveryCache.get(id);
  }

  /** Whether the cache holds `id`. */
  has(id: string): boolean {
    return this.discoveryCache.has(id);
  }

  /** Whether `id` was dropped from the cache and not handed out since. */
  wasDropped(id: string): boolean {
    return this.droppedDiscoveryIds.has(id);
  }

  /** Cache an unregistered element a scan handed out, so executeAction can resolve it later. */
  remember(id: string, element: HTMLElement | SVGElement): void {
    this.discoveryCache.set(id, element);
    // An id a scan hands out again (possibly to another node) is no longer
    // a dropped one.
    this.droppedDiscoveryIds.delete(id);
    this.evict();
  }

  /**
   * Clear the discovery cache before a scan refills it, remembering the ids it
   * held so a later miss on one reports `UB-STALE-ELEMENT` rather than "never
   * registered". An id the scan hands out again leaves that set.
   */
  forget(): void {
    for (const id of this.discoveryCache.keys()) this.rememberDropped(id);
    this.discoveryCache.clear();
  }

  /** Remember one id the discovery cache dropped (newest last, bounded). */
  private rememberDropped(id: string): void {
    // Re-inserting moves the id to the newest end.
    this.droppedDiscoveryIds.delete(id);
    this.droppedDiscoveryIds.add(id);
    if (this.droppedDiscoveryIds.size > MAX_DROPPED_DISCOVERY_IDS) {
      const oldest = this.droppedDiscoveryIds.values().next().value;
      if (oldest !== undefined) this.droppedDiscoveryIds.delete(oldest);
    }
  }

  /**
   * Evict oldest entries from the discovery cache when it exceeds the size limit.
   * Map iterates in insertion order, so the first entries are the oldest.
   */
  private evict(): void {
    if (this.discoveryCache.size <= this.maxDiscoveryCacheSize) return;
    const excess = this.discoveryCache.size - this.maxDiscoveryCacheSize;
    const iter = this.discoveryCache.keys();
    for (let i = 0; i < excess; i++) {
      const key = iter.next().value;
      if (key === undefined) continue;
      this.discoveryCache.delete(key);
      this.rememberDropped(key);
    }
  }

  /**
   * The text input of an unregistered element's semantic id slug — an
   * ADDRESSING KEY input, not a name. Plan
   * `2026-11-24-ui-bridge-executor-find-label-reads-the-canonical-accessible-name`, D4.
   *
   * FROZEN. Agents, workflows and the runner hold executor ids across
   * releases, so this chain (`aria-label`, then `title`, then the scrubbed
   * text cut at 40) is kept byte-for-byte as it was at ui-bridge 69e61bbc,
   * pinned by `action-executor.id-stability.test.ts`. It is never displayed:
   * the row's `label` / `accessibleName` are the canonical accessible name
   * (`canonicalLabelFromName`). Do NOT "unify" it with that name — every id
   * where the two chains differ (`<label for>`, a wrapping `<label>`, an
   * `<img alt>`, the `derived` rung, text past 40 characters, whitespace)
   * would move.
   *
   * §4.6: the slug is derived from aria-label/title/textContent, so inside a
   * content-redaction boundary it would smuggle the secret out as an id.
   * Suppress it there — the element stays addressable by its structural
   * `tag`(-index) id.
   */
  executorIdText(element: HTMLElement | SVGElement): string {
    return isContentRedacted(element)
      ? ''
      : readAriaLabelAttr(element) ||
          readTitleAttr(element) ||
          readScrubbedText(element, undefined, { maxLen: 40 }) ||
          '';
  }

  /**
   * Generate a deterministic, semantic ID for an unregistered element.
   *
   * Priority:
   *  1. data-ui-bridge-test-id attribute (the Item-10 pinning alias)
   *  2. data-testid attribute
   *  3. HTML id attribute (skip React auto-generated IDs like `:r1a:`)
   *  4. Semantic ID: {tagName}-{slugified executorIdText}[-{index}]
   *
   * The semantic fallback produces stable IDs across discover() calls as
   * long as the element's id text and DOM position don't change, making
   * them usable with executeAction(). It is only *mostly* stable: the
   * collision counter is first-free-integer in DOM-walk order, so two
   * same-slug siblings swap suffixes when the DOM reorders. Authors who need
   * a genuinely pinned id stamp `data-ui-bridge-test-id` — the same alias
   * `getBestIdentifier` (core/element-identifier.ts) and `useAutoRegister`
   * already honour above `data-testid`, honoured here so it works on the
   * unregistered-element path too.
   *
   * Note `data-ui-bridge-id` is deliberately NOT read here: it is an OUTPUT
   * the SDK stamps onto elements it has registered (see `useUIElement` /
   * `useAutoRegister`), and a registered element never reaches this function —
   * discover() uses its registry id. Reading it as an input would let one
   * verbatim author-supplied value name two elements with no collision
   * counter to separate them.
   */
  getElementId(element: HTMLElement | SVGElement): string {
    // Item 10 alias — wins over everything, matching `getBestIdentifier`.
    const pinnedId = element.getAttribute('data-ui-bridge-test-id')?.trim();
    if (pinnedId) return pinnedId;

    const testId = element.getAttribute('data-testid');
    if (testId) return testId;

    const htmlId = element.id;
    if (htmlId && !/^:r[0-9a-z]+:$/i.test(htmlId)) return htmlId;

    // Build a semantic ID from the tag name + the frozen id text.
    const tag = element.tagName.toLowerCase();
    const slug = this.executorIdText(element)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 30);

    const base = slug ? `${tag}-${slug}` : tag;

    // Disambiguate: check how many identical IDs we've already cached
    if (!this.discoveryCache.has(base)) return base;

    // Look for a free numeric suffix
    let i = 1;
    while (this.discoveryCache.has(`${base}-${i}`)) i++;
    return `${base}-${i}`;
  }
}

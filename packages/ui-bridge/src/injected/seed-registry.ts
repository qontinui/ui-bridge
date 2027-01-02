/**
 * DOM → registry seeding for injected mode
 *
 * Framework-free analog of the embedded `useAutoRegister` scan→observe→
 * register cycle. Walks the live DOM via the shipping `dom-fallback`
 * substrate (`scanDOMForInteractiveElementRefs`) and registers each
 * interactive node into a real {@link UIBridgeRegistry} with its live
 * `HTMLElement` ref — so the relay command dispatcher (`executeCommand`) can
 * `find`, snapshot, and act on a page that ships **zero** UI Bridge code.
 *
 * Media registers too, through the same `registerMediaInRegistry` the React
 * scanner uses (plan 2026-10-13-image-generation-and-visual-judgment,
 * Phase 5). Before, this seeder registered interactive elements only, so on a
 * page driven by inject-cli every media find answered with nothing — and a
 * media question about an uninstrumented page could not be asked at all.
 *
 * Content registers too, through the same `registerContentInRegistry` (the same
 * plan, Phase 16). A heading is neither interactive nor media, so an
 * uninstrumented page's snapshot held no heading at all, and
 * `text_over_image_contrast` could measure a link over a hero but never the
 * hero's own heading.
 *
 * No React, no app cooperation. This is what makes Tier-1 injected semantics
 * (find / act / snapshot / state-read) work on uninstrumented pages.
 */

import { isBridgeInvisible, type UIBridgeRegistry } from '../core/registry';
import type { RegisteredElement } from '../core/types';
import {
  scanDOMForInteractiveElementRefs,
  computeDomFallbackLabel,
  type DOMFallbackElementRef,
} from '../server/dom-fallback';
import {
  queryMediaCandidates,
  registerMediaInRegistry,
  shouldRegisterMedia,
  mediaRefusedForOwnOpacityAlone,
} from '../react/media-discovery';
import { IMAGE_SLOT_ATTR } from '../react/media-capture';
import { isInspectorPanelNode, withoutInspectorPanelRecords } from '../core/inspector-panel';
import { composedAncestry, opacityBlockers } from '../core/composed-tree';
import { holdsOwnDomRow, isGeometryElement } from '../core/geometry-element';
import { visibilityPassOpacityMemo, withVisibilityPass } from '../core/element-state';
import { createBlockerWatch, isFadeEnd, type BlockerWatch } from '../react/blocker-watch';
import {
  queryContentCandidates,
  registerContentInRegistry,
  shouldRegisterContent,
  contentRefusedForOwnOpacityAlone,
} from '../react/content-discovery';

/** Most media elements the seeder registers, as `useAutoRegister`'s default. */
const MAX_SEEDED_MEDIA = 200;

/** Most content elements the seeder registers, as `useAutoRegister`'s default. */
const MAX_SEEDED_CONTENT = 500;

/** The key this seeder reports refused content rows under. */
const SEED_DROP_SOURCE = 'injected-seed';

/** Content that comes in bulk, seeded after the rest so it cannot crowd it out. */
const BULK_CONTENT_SELECTORS = 'li, td, th, pre, code, dd, dt';

/** Outcome of a single seed pass. */
export interface SeedResult {
  /** Elements newly registered on this pass (interactive, media and content). */
  registered: number;
  /** Elements the interactive, media and content scans matched, before filtering; one both match counts twice. */
  total: number;
}

/** Options for the seeder. */
export interface SeedOptions {
  /**
   * Element → registry-id map tracking what this seeder has already
   * registered. Pass the same map across re-seeds (e.g. from a
   * MutationObserver) so already-registered nodes are skipped instead of
   * duplicated. {@link observeAndSeed} manages this for you, so the injected
   * runtime always has one.
   *
   * The map is also how the seeder tells its own rows from another
   * registrar's. Without it, every row that already holds an element counts
   * as another registrar's: repeated seeding is idempotent, but a `<th>`
   * seeded as content that later gains a `tabindex` keeps its content row and
   * never gets an interactive one, since the seeder promotes only its own.
   */
  tracked?: Map<HTMLElement | SVGElement, string>;
  /**
   * The watch for an `opacity: 0` ancestor this seeder's observer cannot hear
   * lift (`react/blocker-watch.ts`). Each seed is a complete pass: its
   * visibility passes' memos are handed to the watch together, after the last
   * registration. {@link observeAndSeed} manages this for you.
   */
  watch?: BlockerWatch;
  /**
   * Called once a seed completes, with what it refused for an opacity of 0.
   * {@link observeAndSeed} uses it to decide which fade ends could lift a
   * refusal.
   */
  onOpacityRefusals?: (refusals: OpacityRefusals) => void;
}

/** What one complete seed refused for an opacity of 0. */
export interface OpacityRefusals {
  /** Each `opacity: 0` ancestor that painted a candidate away. */
  blockers: ReadonlySet<Element>;
  /**
   * Each content or media candidate refused for its own `opacity: 0` alone
   * (a heading with a delayed fade-in of its own): at any other opacity of its
   * own it would register. Telling that reads its ancestors too, so a faded
   * one above it is among {@link blockers}.
   */
  own: readonly Element[];
}

/** True when the element type carries no actionable verbs worth registering. */
function isActionable(item: DOMFallbackElementRef): boolean {
  return item.element.isConnected;
}

/**
 * Which rows hold each element, and which ids are taken, for the length of one
 * seed. Read from the registry once when the seed begins (a geometry row holds
 * only its host, never the node), then kept current by the registry's events
 * while the seed runs: every registration, the seeder's own and any a registry
 * listener makes during it, and every unregistration. One lookup per
 * candidate, where a scan of the registry per candidate made a seed grow with
 * the square of the page.
 */
interface RowIndex {
  /**
   * The id of a live row that holds `element`: each row the index has seen
   * holding it is checked against the registry, so when one is removed
   * during the seed another that still holds the node answers. The check is
   * core's `holdsOwnDomRow`, so an id a geometry row has since taken over
   * answers for no node.
   */
  holding(element: HTMLElement | SVGElement): string | undefined;
  /** Every id a row holds now: the ids the interactive pass derives avoid them. */
  readonly usedIds: ReadonlySet<string>;
  /** Stop hearing the registry: the seed is over. */
  dispose(): void;
}

function createRowIndex(registry: UIBridgeRegistry): RowIndex {
  const rowsOf = new Map<Element, Set<string>>();
  const usedIds = new Set<string>();
  const add = (row: RegisteredElement | undefined): void => {
    if (!row) return;
    usedIds.add(row.id);
    if (isGeometryElement(row)) return;
    let ids = rowsOf.get(row.element);
    if (!ids) rowsOf.set(row.element, (ids = new Set()));
    ids.add(row.id);
  };
  const holding = (element: HTMLElement | SVGElement): string | undefined => {
    for (const id of rowsOf.get(element) ?? []) {
      if (holdsOwnDomRow(registry, id, element)) return id;
    }
    return undefined;
  };
  for (const row of registry.getAllElements()) add(row);
  const offRegistered = registry.on<{ id: string }>('element:registered', (event) =>
    add(registry.getElement(event.data.id))
  );
  const offUnregistered = registry.on<{ id: string }>('element:unregistered', (event) => {
    // The id is freed only when no row holds it now: a listener that heard this
    // unregistration first may have registered the same id again, and the
    // registration this index heard then must not be undone.
    if (registry.getElement(event.data.id) === undefined) usedIds.delete(event.data.id);
  });
  return {
    holding,
    usedIds,
    dispose: () => {
      offRegistered();
      offUnregistered();
    },
  };
}

/**
 * Register every interactive, media and content element under `root` into `registry`,
 * carrying the live `HTMLElement` ref. Idempotent when a shared `tracked`
 * map is supplied. Element `type` and `actions` are inferred by the registry
 * itself (`registerElement` runs `core/element-kind`'s `inferElementType` /
 * `inferActions` when they're omitted) — the one inferrer and verb table every
 * other path reads, so a seeded node advertises exactly what an auto-registered
 * one does; only the human-readable `label` is carried over from the scan.
 */
export function seedRegistryFromDom(
  registry: UIBridgeRegistry,
  root?: HTMLElement | SVGElement,
  options: SeedOptions = {}
): SeedResult {
  const index = createRowIndex(registry);
  try {
    return seedWithIndex(registry, root, options, index);
  } finally {
    index.dispose();
  }
}

/** {@link seedRegistryFromDom}'s passes, reading which row holds an element from `index`. */
function seedWithIndex(
  registry: UIBridgeRegistry,
  root: HTMLElement | SVGElement | undefined,
  options: SeedOptions,
  index: RowIndex
): SeedResult {
  const tracked = options.tracked;
  const scanned = scanDOMForInteractiveElementRefs(root);

  // Each visibility pass below, with its memo kept for the watch.
  const passMemos: ReadonlyMap<Element, number>[] = [];
  const seedPass = <T>(fn: () => T): T =>
    withVisibilityPass(() => {
      const result = fn();
      const memo = visibilityPassOpacityMemo();
      if (memo && (options.watch || options.onOpacityRefusals)) passMemos.push(memo);
      return result;
    });

  // The ids rows hold now, kept current through the seed (another registrar's
  // registrations during it included), so a derived id never lands on one.
  const usedIds = index.usedIds;
  const rowHolding = index.holding;
  // Candidates refused for their own opacity, when someone asked for them.
  const ownOpacity: Element[] | null = options.onOpacityRefusals ? [] : null;

  let registered = 0;
  for (const item of scanned) {
    const heldId = tracked?.get(item.element);
    if (heldId !== undefined && holdsOwnDomRow(registry, heldId, item.element)) {
      // This seeder's own row (a geometry row under its id is not: its
      // `element` is a host it shares). One seeded as content that has since
      // become interactive (a <th> a table plugin gave a tabindex) is
      // promoted: a content row has no actions, so left alone it could never
      // be clicked. Anything else this element holds stays as it is.
      if (registry.getElement(heldId)?.category !== 'content') continue;
      registry.unregisterElement(heldId, undefined, item.element);
      tracked?.delete(item.element);
    } else {
      // A mapping whose row is no longer this element's is stale and dropped:
      // another registrar (the hook's content discovery, a live route's heading
      // displacing a cached one) has given the id to another node, whose row
      // keeps its claim on the id, or the row is gone. An element another
      // registrar's row holds now, whether this seeder once held it or never
      // did, is that registrar's: the seeder registers no second row for it,
      // and never prunes or promotes that row. Every seed reads this afresh.
      if (heldId !== undefined) tracked?.delete(item.element);
      if (rowHolding(item.element) !== undefined) continue;
    }
    if (isBridgeInvisible(item.element) || !isActionable(item)) continue;

    // A promoted row keeps an id its author chose: an assertion may name it. Only
    // a promoted row: a content row under an authored id holds exactly that id
    // (`registerContentInRegistry` never numbers one), so a held id equal to the
    // element's `data-content-id` marks it, the seeder's own row or one another
    // registrar has since removed or taken. Everything else this scan finds,
    // a control whose row another registrar removed included, keeps the id it
    // always had. When another node's row has taken the author's id, the
    // promoted node still carries it, disambiguated below, and the holder keeps
    // the bare one.
    const contentId = item.element.getAttribute('data-content-id');
    const authored = heldId !== undefined && heldId === contentId ? contentId : null;
    let id = authored || item.id;
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }

    const node = item.element;
    const reg = registry.registerElement(id, node, {
      label: item.label || undefined,
      // `label` above is the value scraped on THIS pass and is never touched
      // again — the `tracked` short-circuit at the top of this loop means a
      // node discovered once is never re-labelled, so an `aria-label` that
      // changes later would be served stale forever (including on an explicit
      // `discover`). Hand the registry the same derivation, with the same
      // `|| undefined` normalization, so `refreshScrapedText()` can re-read it on
      // the snapshot / find / discover paths.
      labelSource: () => computeDomFallbackLabel(node) || undefined,
      origin: 'auto',
    });

    tracked?.set(item.element, reg.id);
    registered++;
  }

  // Media — the React scanner's own registration, so the ids, the
  // collision rule and the observation are identical across both runtimes.
  // Background images stay off, as `useAutoRegister`'s default.
  const mediaRoot = root ?? document.body;
  const media = mediaRoot ? queryMediaCandidates(mediaRoot) : [];
  // As in the loop above: an element this seeder holds counts as registered
  // while the row under its held id is still its own, and a stale mapping is
  // dropped. An element another registrar's row holds counts as registered
  // too, so the seeder adds no second row for it and leaves that row to its
  // registrar. With no `tracked` map, any row holding it counts.
  const isRegistered = (el: HTMLElement | SVGElement): boolean => {
    const heldId = tracked?.get(el);
    if (heldId !== undefined) {
      if (holdsOwnDomRow(registry, heldId, el)) return true;
      tracked?.delete(el);
    }
    return rowHolding(el) !== undefined;
  };
  // The gate's verdicts are read in ONE visibility pass (a shared ancestor's
  // opacity is read once), and the registrations, which emit to subscriber
  // code, run after it. A pass reads only as many admitted candidates as the
  // cap leaves room for, as the one-at-a-time loop stopped at the cap; it runs
  // again only when a registration yields no id or the re-check before it
  // skips an image.
  let mediaCount = registry.getAllMediaElements().length;
  // Whether a row other than this seeder's own holds `el` (with no `tracked`
  // map, any row), and the images the pass refused for that.
  const heldByAnother = (el: HTMLElement | SVGElement): boolean => {
    const heldId = tracked?.get(el);
    const own = heldId !== undefined && holdsOwnDomRow(registry, heldId, el);
    return !own && rowHolding(el) !== undefined;
  };
  const heldElsewhere: (HTMLElement | SVGElement)[] = [];
  let nextMedia = 0;
  while (nextMedia < media.length && mediaCount < MAX_SEEDED_MEDIA) {
    const room = MAX_SEEDED_MEDIA - mediaCount;
    const admitted: (HTMLElement | SVGElement)[] = [];
    seedPass(() => {
      while (nextMedia < media.length && admitted.length < room) {
        const el = media[nextMedia++];
        if (shouldRegisterMedia(el, {}, isRegistered)) admitted.push(el);
        else if (ownOpacity && mediaRefusedForOwnOpacityAlone(el, isRegistered))
          ownOpacity.push(el);
        else if (heldByAnother(el)) heldElsewhere.push(el);
      }
    });
    for (const el of admitted) {
      // A listener on an earlier registration may have given it a row since its
      // verdict was read.
      if (isRegistered(el)) continue;
      const id = registerMediaInRegistry(registry, el);
      if (id === null) continue;
      tracked?.set(el, id);
      mediaCount++;
      registered++;
    }
  }

  // Content — the React scanner's own registration, as for media above. Each
  // element is judged once more on every pass, since one with no text yet can
  // gain it; `isRegistered` is what stops a re-seed registering it twice.
  // Headings and prose go first, so that when the cap binds in a pass it binds on
  // table cells and list items, not on a hero heading further down the page. Only
  // within a pass: nothing evicts a row, so a heading mounted after a large table
  // filled the cap gets none. The pass does not stop at the cap: it counts every
  // registrable element it had to refuse and reports that count, which the
  // snapshot serves as `registration.contentDropped`.
  const matched = mediaRoot ? queryContentCandidates(mediaRoot) : [];
  const isBulk = (el: HTMLElement | SVGElement) => el.matches(BULK_CONTENT_SELECTORS);
  const content = [...matched.filter((el) => !isBulk(el)), ...matched.filter(isBulk)];
  let contentCount = registry.getAllElements().filter((e) => e.category === 'content').length;
  const refused: (HTMLElement | SVGElement)[] = [];
  // The gate's verdict for every candidate not yet registered, in ONE
  // visibility pass; the registrations run after it. One a displacement below
  // unregisters is read unmemoised when the loop reaches it.
  const contentVerdicts = seedPass(() => {
    const read = new Map<HTMLElement | SVGElement, boolean>();
    for (const el of content) {
      // The scan above can hold an element a content selector matches too.
      if (isRegistered(el)) continue;
      const verdict = shouldRegisterContent(el);
      read.set(el, verdict);
      if (!verdict && ownOpacity && contentRefusedForOwnOpacityAlone(el)) ownOpacity.push(el);
    }
    return read;
  });
  for (const el of content) {
    if (isRegistered(el) || !(contentVerdicts.get(el) ?? shouldRegisterContent(el))) continue;
    if (contentCount >= MAX_SEEDED_CONTENT) {
      refused.push(el);
      continue;
    }
    // A seeded row React hid offscreen (a cached route) that loses its id to
    // this element is forgotten, so a later pass registers it again on reveal.
    const id = registerContentInRegistry(registry, el, (displaced) => {
      tracked?.delete(displaced);
    });
    if (id === null) continue;
    tracked?.set(el, id);
    contentCount++;
    registered++;
  }
  // The pass's whole refused set, so it replaces the previous pass's: a refused
  // element that has since got a row, or left the page, is no longer counted.
  registry.reportContentDropped(SEED_DROP_SOURCE, refused);

  // An image the media pass refused because another registrar's row held it,
  // whose row a listener has removed during this seed, is read again now, as
  // the interactive and content passes read theirs at registration, rather
  // than at the next seed.
  for (const el of heldElsewhere) {
    if (mediaCount >= MAX_SEEDED_MEDIA) break;
    if (isRegistered(el) || !shouldRegisterMedia(el, {}, isRegistered)) continue;
    const id = registerMediaInRegistry(registry, el);
    if (id === null) continue;
    tracked?.set(el, id);
    mediaCount++;
    registered++;
  }

  // The seed read every candidate under the root, so the watch may disarm too,
  // and what it refused for an opacity of 0 is complete.
  if (options.watch || options.onOpacityRefusals) {
    const memo = new Map<Element, number>();
    for (const passMemo of passMemos) for (const [el, product] of passMemo) memo.set(el, product);
    options.watch?.note(memo, true);
    options.onOpacityRefusals?.({
      blockers: new Set(opacityBlockers(memo)),
      own: ownOpacity ?? [],
    });
  }

  return { registered, total: scanned.length + media.length + content.length };
}

/** Options for {@link observeAndSeed}. */
export interface ObserveOptions {
  /** Debounce (ms) for re-seeding after DOM mutations. Default 100. */
  debounceMs?: number;
  /**
   * Called after every seed pass (the initial pass and each debounced re-seed),
   * with the registry's interactive and media element count at that point. The
   * injected bootstrap uses this to drive its settle tracker. The count is read
   * from the registry (not {@link SeedResult.registered}) so it reflects removals
   * too. Content rows do NOT count: a `<h1>Loading…</h1>` splash must not read as
   * the page having arrived, and a text-only page keeps its typed BLOCKED answer.
   * Not called for a reseed only the blocker watch asked for that changed
   * nothing (it seeded nothing, and the count is the one last reported).
   */
  onSeed?: (elementCount: number) => void;
}

/** What {@link observeAndSeed} returns: call it to disconnect. */
export interface SeedObserver {
  (): void;
  /**
   * Run a re-seed that is waiting out its debounce NOW. No-op when none is
   * pending, so a read of a quiet page costs nothing.
   */
  flushPending(): void;
}

/**
 * Seed once, then keep the registry live via a `MutationObserver` mirroring
 * `useAutoRegister`: new subtrees are (debounced) re-seeded; removed nodes are
 * unregistered immediately. Returns a disconnect function, which also carries
 * {@link SeedObserver.flushPending}.
 *
 * Safe to call only once the page realm has a `document.body` — the injected
 * bootstrap defers this until DOM-ready (init-scripts run at document_start,
 * before `<body>` exists).
 */
export function observeAndSeed(
  registry: UIBridgeRegistry,
  root: HTMLElement | SVGElement = document.body,
  options: ObserveOptions = {}
): SeedObserver {
  const tracked = new Map<HTMLElement | SVGElement, string>();
  const debounceMs = options.debounceMs ?? 100;
  const onSeed = options.onSeed;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Whether the observer asked for the pending reseed (else only the watch did).
  let observerAsked = false;
  const runReseed = () => {
    timer = null;
    const watchOnly = !observerAsked;
    observerAsked = false;
    reseed(watchOnly);
  };
  // The observer's debounce: each page change restarts it.
  const scheduleReseed = () => {
    observerAsked = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(runReseed, debounceMs);
  };
  // The watch's throttle, as in `useAutoRegister`: a notification while a
  // reseed is pending changes nothing, so a stream of changes in a watched
  // tree (an attribute ticking in a shadow tree) cannot postpone it.
  const scheduleWatchedReseed = () => {
    if (timer === null) timer = setTimeout(runReseed, debounceMs);
  };

  // A refused heading or image under an `opacity: 0` ancestor whose lifting
  // the observer below cannot hear (a class on `<html>`, a `<style>` removed
  // from `<head>`, a fade inside a shadow tree) is read again by a reseed the
  // watch schedules.
  const watch = createBlockerWatch(root, scheduleWatchedReseed);
  // What the last seed (each is a complete pass) refused for an opacity of 0:
  // the blockers that painted a candidate away, and the candidates refused for
  // their own opacity alone.
  let refusingBlockers: ReadonlySet<Element> = new Set();
  let ownFaded: ReadonlySet<Element> = new Set();
  const onOpacityRefusals = ({ blockers, own }: OpacityRefusals): void => {
    refusingBlockers = blockers;
    ownFaded = new Set(own);
  };

  let reportedCount: number | null = null;
  const reseed = (watchOnly = false) => {
    const result = seedRegistryFromDom(registry, root, { tracked, watch, onOpacityRefusals });
    const count = registry.getAllElements().filter((e) => e.category !== 'content').length;
    // A reseed only the watch asked for that changed nothing is not page
    // activity. Reported, it would restart the settle tracker's quiet window
    // once per debounce for as long as a watched tree keeps changing (an
    // attribute ticking in a shadow tree), holding settle to its cap.
    if (watchOnly && result.registered === 0 && count === reportedCount) return result;
    reportedCount = count;
    onSeed?.(count);
    return result;
  };

  // Initial pass.
  reseed();

  const pruneRemoved = (el: HTMLElement | SVGElement) => {
    const id = tracked.get(el);
    if (id && !el.isConnected) {
      // Ownership-guarded: a row this element lost to another (a hidden cached
      // route's heading displaced by the live one) is that element's now.
      registry.unregisterElement(id, undefined, el);
      tracked.delete(el);
    }
  };

  const observer = new MutationObserver((records) => {
    // A removed node is pruned whatever it was part of, the inspector panel
    // included, so the registry never keeps a detached element.
    for (const m of records) {
      m.removedNodes.forEach((node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        pruneRemoved(el);
        el.querySelectorAll<HTMLElement>('*').forEach(pruneRemoved);
      });
    }
    // The debug inspector panel's own DOM (its root's toggle, its re-renders)
    // is not a page change: it must not schedule a re-seed.
    if (withoutInspectorPanelRecords(records).length === 0) return;
    scheduleReseed();
  });

  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    // `src` / `srcset` / the image-slot marker: an image swapped in place is a
    // new image to consider, as in `useAutoRegister`.
    attributeFilter: [
      'class',
      'style',
      'hidden',
      'disabled',
      'aria-hidden',
      // A control can gain its interactivity from these alone, and a row seeded
      // as content is only promoted on a re-seed.
      'role',
      'tabindex',
      'src',
      'srcset',
      IMAGE_SLOT_ATTR,
    ],
  });

  // A fade under the root can end with no mutation the observer hears (an
  // opacity transition whose end value comes from a rule, a CSS animation from
  // `opacity: 0` with fill-mode backwards), so its end can lift a refusal, as
  // `useAutoRegister`'s `handleFadeEnd` hears. Only a fade that could have
  // lifted one reseeds. Its target is, or lies inside, a blocker that refused
  // something in the last seed; or it is a candidate that seed refused for its
  // own opacity alone (a heading with a delayed fade-in of its own). When a
  // section and its heading fade in one after the other, the seed that refused
  // the heading read the section too and recorded it as a blocker, so either
  // end is heard. Any other fade end costs nothing: a hover fade on a visible
  // list item, or on a card around text at `opacity: 0` it never reveals, or
  // on an `aria-hidden` icon no fade could register. Heard
  // in the capture phase, so a handler below the root that stops the event
  // does not hide it. Through the watch's throttle: a stream of fade ends
  // cannot postpone a reseed, and one that changed nothing does not feed
  // settle.
  const handleRootFadeEnd = (event: Event): void => {
    if (!isFadeEnd(event) || (refusingBlockers.size === 0 && ownFaded.size === 0)) return;
    const target = event.target as Node | null;
    if (!target || target.nodeType !== Node.ELEMENT_NODE || isInspectorPanelNode(target)) return;
    const element = target as Element;
    const couldLift =
      ownFaded.has(element) || composedAncestry(element).some((el) => refusingBlockers.has(el));
    if (!couldLift) return;
    scheduleWatchedReseed();
  };
  root.addEventListener('transitionend', handleRootFadeEnd, true);
  root.addEventListener('animationend', handleRootFadeEnd, true);

  const flushPending = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    runReseed();
  };

  const disconnect = (): void => {
    observer.disconnect();
    root.removeEventListener('transitionend', handleRootFadeEnd, true);
    root.removeEventListener('animationend', handleRootFadeEnd, true);
    watch.dispose();
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    // A stopped seeder no longer keeps its refused set current, so it withdraws it.
    registry.endContentCount(SEED_DROP_SOURCE);
  };
  return Object.assign(disconnect, { flushPending });
}

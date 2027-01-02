/**
 * Design structure — the in-page half of the structural quality metrics
 * (`specs/quality/*`, which are pure). For `/design/evaluate` only
 * (`collectDesignData` with `structure: true`), it reads per element:
 *
 *  - the canonical visibility verdict (`readElementVisibility`, one
 *    `withVisibilityPass` for the batch), so "rendered" means what the control
 *    snapshot means by it — with off-screen counted as rendered;
 *  - the nearest REGISTERED ancestor (`parentId`), across unregistered wrappers;
 *  - the nearest functional group ancestor (form, search, table, toolbar,
 *    dialog, nav, else a list, else a sectioning region), registered or not;
 *  - the nearest landmark ancestor (banner, navigation, main, contentinfo,
 *    complementary), registered or not, starting from the density metric's
 *    rule plus role-aware ancestor scoping;
 *  - scroll extent, tag, computed role, a button/input `type`;
 *  - the backdrop painted behind it (`backdrop`, `ai/design-backdrop.ts`):
 *    its paint ancestors' backgrounds composited up to an opaque layer or the
 *    page canvas, or why that is unmeasured;
 *  - the text of text-bearing elements, through the redaction-safe reader only.
 *
 * and, per page, the document's scroll extent (`pageViewportContext`) and the
 * visible text blocks no registered element carries.
 */

import type { ElementStructure, QualityGroupKind, QualityHiddenReason } from '../core/types';
import {
  closestWhere,
  computeAriaLabel,
  computeRoleSafe,
  explicitAriaRole,
  explicitRoleSelector,
  hasExplicitAriaRole,
  readTitleAttr,
} from '../core/a11y';
import { isGridElement, isMainPane } from '../specs/quality/overflow';
import { readScrubbedText, scrubContent } from '../core/redaction';
import { readElementVisibility, withVisibilityPass } from '../core/element-state';
import { backdropResolver } from './design-backdrop';
import { paintedOverPct } from './design-cover';
import { pageViewportContext } from '../control/page-scroll-container';
import type { QualityTextBlock, ViewportDimensions } from '../specs/quality-types';
import { PRIMARY_LIST_MIN_ITEMS } from '../specs/quality/primary-content';
import { landmarkOfRole, landmarkOfTag } from '../density/structure';
import type { DensityLandmark } from '../density/schema';

/** Tunable: the longest text read per element. */
export const STRUCTURE_TEXT_MAX = 300;
/** Tunable: an unregistered element's own text must be at least this long to count as a text block. */
export const TEXT_BLOCK_MIN_CHARS = 12;
/** Tunable: unregistered text blocks are read down to this many viewport heights. */
export const TEXT_BLOCK_SCREENS = 2;
/** Text blocks read per page, at most. */
export const TEXT_BLOCK_CAP = 200;

/** Elements whose own text the metrics read. */
const TEXT_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'th',
  'label',
  'legend',
  'caption',
  'figcaption',
  'dt',
  'button',
  'a',
  'summary',
  'select',
]);
const TEXT_ROLES = new Set(['heading', 'columnheader', 'rowheader', 'button', 'link']);

/** An element whose own text the metrics read: a text tag, or a text role. */
export function isTextBearing(el: Element, roleOf = computeRoleSafe): boolean {
  if (TEXT_TAGS.has(el.tagName.toLowerCase())) return true;
  const role = roleOf(el);
  return role !== undefined && TEXT_ROLES.has(role);
}

/** Tags of functional group ancestors. */
const GROUP_TAGS = new Set(['form', 'table', 'dialog', 'nav']);
/** Explicit roles of functional group ancestors. */
const GROUP_ROLES = [
  'search',
  'form',
  'table',
  'grid',
  'treegrid',
  'toolbar',
  'dialog',
  'alertdialog',
  'navigation',
];

/**
 * Whether an element may be a functional group: a group tag, or an explicit
 * group role read through `hasExplicitAriaRole` (ARIA's token rule: any case,
 * the first recognised token of a list), so `role="Toolbar"` and `role="x
 * toolbar"` are toolbars. `groupKind` then decides which group it is.
 *
 * Lists are kept apart on purpose: the nearest candidate wins, so a `ul` among
 * them would beat the `nav` or `form` around it. A list claims an element only
 * when no table, form, nav, toolbar or dialog ancestor does, and it outranks
 * the `article`/`section` around its items (the cards of a result list are the
 * list's members). See `isListGroup` for which elements are lists.
 */
function isGroupCandidate(el: Element): boolean {
  return GROUP_TAGS.has(el.tagName.toLowerCase()) || hasExplicitAriaRole(el, ...GROUP_ROLES);
}

/** Tags of sectioning regions. */
const REGION_TAGS = 'section,article,aside,main';

/** Whether an element is a sectioning region: a region tag, or an explicit `region` / `main` role. */
function isRegion(el: Element): boolean {
  return el.matches(REGION_TAGS) || hasExplicitAriaRole(el, 'region', 'main');
}

/** Elements whose content is never a text block of its own. */
const NON_TEXT_BLOCK = 'script,style,noscript,template,svg,button,a,select,option,textarea,input';

/**
 * Whether an element is a navigation group by its role: an explicit
 * `navigation` role makes any element one, and a `<nav>` is one only while no
 * other recognised explicit role overrides its implicit navigation. So
 * `<nav role="none">` / `role="presentation"` / `role="generic"`, and a
 * `<nav>` given another landmark role (`role="main"`) or any other role, is
 * not a nav group, read through the same `explicitAriaRole` the landmark
 * resolver uses. Every group role is read that way — any case, the first
 * recognised token of a list — so `role="Navigation"` and `role="x
 * navigation"` are nav groups as well as navigation landmarks. Only nav and
 * list groups (`isListGroup`) let an explicit role override the tag: a
 * `form` / `table` / `dialog` tag is that group whatever its role.
 */
function isNavigationGroup(el: Element): boolean {
  const role = explicitAriaRole(el);
  if (role === 'navigation') return true;
  return el.tagName.toLowerCase() === 'nav' && role === null;
}

function groupKind(el: Element): QualityGroupKind {
  const tag = el.tagName.toLowerCase();
  const role = explicitAriaRole(el);
  if (role === 'search') return 'search';
  if (tag === 'form' || role === 'form') return 'form';
  if (tag === 'table' || role === 'table' || role === 'grid' || role === 'treegrid') return 'table';
  if (role === 'toolbar') return 'toolbar';
  if (tag === 'dialog' || role === 'dialog' || role === 'alertdialog') return 'dialog';
  if (isNavigationGroup(el)) return 'nav';
  if (isListGroup(el)) return 'list';
  return 'region';
}

/**
 * Whether an element is a list group, read through the same `explicitAriaRole`
 * the nav groups and the landmark resolver use: an explicit `list` / `feed`
 * role makes any element one, and a `ul` / `ol` is one only while no
 * recognised explicit role overrides its implicit list. So `ul[role=menu]`
 * / `tablist` / `listbox` / `presentation` / `none` / `generic` is not a list group (a menu
 * is not a result list) and its items resolve as they did before lists
 * existed, while an empty or unrecognised role (`ul[role=""]`,
 * `ul[role="x-custom"]`) falls back to the list, as ARIA's role fallback does.
 */
function isListGroup(el: Element): boolean {
  const role = explicitAriaRole(el);
  if (role === 'list' || role === 'feed') return true;
  const tag = el.tagName.toLowerCase();
  return (tag === 'ul' || tag === 'ol') && role === null;
}

/** Every element that holds items of its own, whatever its role: an item belongs to the nearest. */
function isListLike(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'ul' || tag === 'ol') return true;
  const role = explicitAriaRole(el);
  return role === 'list' || role === 'feed';
}

/**
 * The element's functional group: the nearest `isGroupCandidate` ancestor (or
 * the element itself) that is a group by its role (a `<nav>` whose explicit
 * role overrides navigation is skipped, and the search continues above it),
 * else the nearest list group, else the nearest region.
 */
function groupRootOf(el: Element): Element | null {
  const group = closestWhere(el, (g) => {
    if (!isGroupCandidate(g)) return false;
    const kind = groupKind(g);
    return kind !== 'region' && kind !== 'list';
  });
  return group ?? closestWhere(el, isListGroup) ?? closestWhere(el, isRegion);
}

/**
 * A list item counts when the collector would call it rendered (not hidden, not
 * zero-size). Known limitation: an `li` with `display: contents` has no box of
 * its own, so it reads as zero-size and is not counted.
 */
function isRenderedItem(item: Element): boolean {
  const el = item as HTMLElement;
  return renderVerdict(el, el.ownerDocument?.defaultView?.getComputedStyle(el)).visible;
}

const isArticle = (el: Element) =>
  el.tagName.toLowerCase() === 'article' || explicitAriaRole(el) === 'article';
const isListItem = (el: Element) =>
  el.tagName.toLowerCase() === 'li' || explicitAriaRole(el) === 'listitem';

/**
 * The rendered items of a list: its `li` / `role=listitem` descendants whose
 * nearest list-like ancestor (`ul`, `ol`, `role=list`, `role=feed`, whatever
 * its role) is this one, so neither a nested list's items nor those of a
 * `ul[role=menu]` inside it are credited to it; for a `role=feed`, its
 * `article` / `role=article` descendants (ARIA allows wrapper divs between the
 * feed and its articles) that no nested list owns and no other article
 * encloses and that render — a reply nested in an article is not an item.
 * When the feed has owned articles but none renders, its items are its
 * rendered top-level children that do not contain one (a visible wrapper
 * around a hidden article is not an item; a plain card beside a hidden
 * sentinel article is). A feed with no article at all counts its rendered
 * top-level children.
 */
function listItemCount(list: Element): number {
  const ownedHere = (e: Element) => closestWhere(e.parentElement, isListLike) === list;
  if (explicitAriaRole(list) === 'feed') {
    // The feed's own articles, hidden ones included: whether it HAS articles
    // does not depend on whether they render.
    const owned = Array.from(
      list.querySelectorAll(`article, ${explicitRoleSelector(['article'])}`)
    ).filter((a) => {
      if (!isArticle(a) || !ownedHere(a)) return false;
      for (let p = a.parentElement; p && p !== list; p = p.parentElement)
        if (isArticle(p)) return false;
      return true;
    });
    const rendered = owned.filter(isRenderedItem).length;
    if (rendered > 0) return rendered;
    return Array.from(list.children).filter(
      (child) => isRenderedItem(child) && !owned.some((a) => child.contains(a))
    ).length;
  }
  return Array.from(list.querySelectorAll(`li, ${explicitRoleSelector(['listitem'])}`)).filter(
    (item) => isListItem(item) && ownedHere(item) && isRenderedItem(item)
  ).length;
}

/**
 * Whether a list's collected landmark (`landmarkResolver`) is the page's own
 * chrome: every landmark but `main`. So a `header` / `footer` is chrome only
 * when HTML-AAM's scoping makes it the banner / contentinfo (one inside
 * `main`, `article`, `section`, `aside`, `nav`, or an ancestor with such a
 * role, is not), an `aside` is complementary, and an explicit role decides
 * over the tag — the same landmark that decides chrome above the primary
 * content (`specs/quality/primary-content.ts` `isChrome`).
 */
function isPageChromeLandmark(landmark: DensityLandmark | null): boolean {
  return landmark !== null && landmark !== 'main';
}

/**
 * Whether `list` sits inside another list that is itself big enough to be
 * primary content (`PRIMARY_LIST_MIN_ITEMS` items), at any distance outward
 * through lists that are not. A tag list in a result card is part of the
 * results; a list in a two-item `ul.sections`, or in a bare `ul > li` wrapper,
 * is not part of anything that could be the answer.
 */
function enclosingListCounts(list: Element, memo: Map<Element, number>): boolean {
  // Walk outward past enclosing lists too small to count (a 2-item facet list
  // between a tag list and the results) to the first one that does.
  for (
    let outer = closestWhere(list.parentElement, isListGroup);
    outer;
    outer = closestWhere(outer.parentElement, isListGroup)
  ) {
    let n = memo.get(outer);
    if (n === undefined) {
      n = listItemCount(outer);
      memo.set(outer, n);
    }
    if (n >= PRIMARY_LIST_MIN_ITEMS) return true;
  }
  return false;
}

function labelOf(el: Element): string | undefined {
  const label = computeAriaLabel(el);
  if (!label) return undefined;
  const scrubbed = scrubContent(label.replace(/\s+/g, ' ').trim(), el as HTMLElement);
  return scrubbed ? String(scrubbed).slice(0, 120) : undefined;
}

function rectOf(el: Element): { x: number; y: number; width: number; height: number } {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/** Rendered, from the canonical verdict: off-screen and partly occluded count as rendered. */
export function renderVerdict(
  el: HTMLElement,
  style: CSSStyleDeclaration | undefined
): {
  visible: boolean;
  hiddenReason?: QualityHiddenReason;
  occludedPct?: number;
} {
  if (!el.isConnected) return { visible: false, hiddenReason: 'detached' };
  const v = readElementVisibility(el);
  if (v.visibilityReason === 'hidden') return { visible: false, hiddenReason: 'hidden' };
  if (v.visibilityReason === 'no-layout') return { visible: false, hiddenReason: 'no-layout' };
  // The browser skips what a closed `<details>` or `content-visibility: hidden` holds.
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility())
    return { visible: false, hiddenReason: 'hidden' };
  // Clipped away entirely by an ancestor that cannot scroll it back: the
  // visually-hidden pattern (a skip link, screen-reader-only table headers).
  if (v.visibilityReason === 'clipped' && (v.clippedPct ?? 0) >= 100 && !v.clipScrollable)
    return { visible: false, hiddenReason: 'clipped' };
  if (isVisuallyHidden(el, style)) return { visible: false, hiddenReason: 'clipped' };
  return {
    visible: true,
    occludedPct: v.occludedPct === undefined ? undefined : paintedOverPct(el),
  };
}

/**
 * The screen-reader-only pattern: a box of at most `VISUALLY_HIDDEN_MAX_PX` on
 * a side, or one clipped to nothing by `clip: rect(0 0 0 0)` or a
 * `clip-path: inset(50%)` / `inset(100%)`. The element stays in the
 * accessibility tree and paints nothing, so it is not page content.
 */
function isVisuallyHidden(el: HTMLElement, style: CSSStyleDeclaration | undefined): boolean {
  const r = el.getBoundingClientRect();
  if (r.width <= VISUALLY_HIDDEN_MAX_PX || r.height <= VISUALLY_HIDDEN_MAX_PX) return true;
  if (!style) return false;
  const clip = style.clip.replace(/\s|,/g, '');
  if (clip === 'rect(0px0px0px0px)' || clip === 'rect(0000)') return true;
  return /inset\(\s*(50|100)%/.test(style.clipPath);
}

/** Tunable: a box this small on either side is the visually-hidden pattern, not content. */
export const VISUALLY_HIDDEN_MAX_PX = 1.5;

interface GroupIndex {
  groupOf(el: Element): ElementStructure['group'];
}

/** Groups, keyed by their registered id or numbered per kind in document order. */
function buildGroupIndex(
  elements: readonly Element[],
  idOf: Map<Element, string>,
  landmarkOf: (el: Element) => DensityLandmark | null
): GroupIndex {
  const groupEls = new Set<Element>();
  const groupOfEl = new Map<Element, Element | null>();
  for (const element of elements) {
    const g = groupRootOf(element);
    groupOfEl.set(element, g);
    if (g) groupEls.add(g);
  }
  const ordered = Array.from(groupEls).sort((a, b) =>
    a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  );
  const counters = new Map<QualityGroupKind, number>();
  const itemCounts = new Map<Element, number>();
  const info = new Map<Element, NonNullable<ElementStructure['group']>>();
  for (const g of ordered) {
    const kind = groupKind(g);
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    const region = closestWhere(g.parentElement, isRegion);
    info.set(g, {
      key: idOf.get(g) ?? `${kind}#${n}`,
      kind,
      rect: rectOf(g),
      label: labelOf(g) ?? (region ? labelOf(region) : undefined),
      ...(kind === 'list'
        ? {
            itemCount: listItemCount(g),
            ...(enclosingListCounts(g, itemCounts) ? { nestedInList: true } : {}),
            ...(isPageChromeLandmark(landmarkOf(g)) ? { pageChrome: true } : {}),
          }
        : {}),
    });
  }
  return {
    groupOf: (el) => {
      const g = groupOfEl.get(el);
      return g ? info.get(g) : undefined;
    },
  };
}

/**
 * The element's parent in the flat tree: the `<slot>` it is assigned to when
 * it is slotted into a shadow tree, else its parent element, else, at the top
 * of a shadow tree, the shadow root's host. A slotted light-DOM child renders
 * inside the slot, so its landmark ancestry is the shadow tree's, not its
 * light-DOM parent's (the host).
 */
function parentAcrossShadow(el: Element): Element | null {
  const slot = el.assignedSlot;
  if (slot) return slot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in root
    ? ((root as ShadowRoot).host ?? null)
    : null;
}

/**
 * The implicit-tag equivalent of an explicit role that scopes a `header` /
 * `footer` under HTML-AAM (an ancestor with role main, navigation,
 * complementary, region or article scopes it as its tag would). Mapping the
 * role onto a tag lets the walk reuse density's single sectioning rule in
 * `landmarkOfTag` rather than keep a second set here.
 */
const SCOPING_ROLE_TAG: Readonly<Record<string, string>> = {
  main: 'main',
  navigation: 'nav',
  complementary: 'aside',
  region: 'section',
  article: 'article',
};

/**
 * The tag an ancestor contributes to a `header` / `footer`'s ancestry. Any
 * recognised explicit role replaces the ancestor's tag, as it does in `own`
 * below: a scoping role contributes its tag equivalent, and every other role
 * (`none`, `presentation`, `generic`, `button`, `list`, `group`, ...) strips the
 * tag's scoping (an empty tag scopes nothing). So `<article role="button">
 * <header>` is the banner, as `<article role="none"><header>` is. Settled
 * against Chromium's accessibility tree (147): `<article role="none|button|
 * generic">`, `<section role="group">` and `<main role="list">` each leave the
 * `<header>` a `banner`, while `<div role="main|navigation|complementary|
 * article">` scope it to a section header. One divergence is kept on purpose:
 * Chromium does not scope by `role="region"` on a `div`, which HTML-AAM lists
 * beside the others; this follows HTML-AAM.
 */
function scopingTagOf(el: Element): string {
  const role = explicitAriaRole(el);
  if (role !== null) return SCOPING_ROLE_TAG[role] ?? '';
  return el.tagName.toLowerCase();
}

/**
 * The nearest landmark of an element in the live DOM, the element itself
 * included, registered or not, starting from the density metric's rule
 * (`density/structure.ts` `landmarkOfRole` / `landmarkOfTag`): an explicit
 * landmark role wins, any other recognised role (`generic` included) means no
 * landmark of its own; with no role the tag decides, and a
 * `header` / `footer` is scoped by its ancestors' tags and scoping roles
 * (HTML-AAM; see `SCOPING_ROLE_TAG`). The walk follows the flat tree: a
 * slotted element steps to its slot, and the top of a shadow tree steps to its
 * host, so the ancestry is complete and the scoping is always decidable
 * (a `<header>` in a shadow tree hosted inside an `<article>` is not the
 * banner). One exception: a node slotted into a CLOSED shadow root has no
 * `assignedSlot`, so it walks its light-DOM ancestry (via the host), not the
 * flat tree. Memoised for one
 * collection: ancestry and roles may change between reports.
 */
function landmarkResolver(): (el: Element) => DensityLandmark | null {
  const memo = new Map<Element, DensityLandmark | null>();
  const own = (el: Element): DensityLandmark | null => {
    const role = explicitAriaRole(el);
    const byRole = landmarkOfRole(role);
    if (byRole !== null) return byRole;
    // Any other explicit role, `generic` included, overrides the tag's implicit one.
    if (role !== null) return null;
    const tag = el.tagName.toLowerCase();
    const above: string[] = [];
    if (tag === 'header' || tag === 'footer') {
      for (let p = parentAcrossShadow(el); p; p = parentAcrossShadow(p)) {
        above.unshift(scopingTagOf(p));
      }
    }
    return landmarkOfTag(tag, above, true);
  };
  const landmarkOf = (el: Element): DensityLandmark | null => {
    const known = memo.get(el);
    if (known !== undefined) return known;
    const parent = parentAcrossShadow(el);
    const lm = own(el) ?? (parent ? landmarkOf(parent) : null);
    memo.set(el, lm);
    return lm;
  };
  return landmarkOf;
}

function nearestRegistered(el: Element, idOf: Map<Element, string>): string | undefined {
  for (let p = parentAcrossShadow(el); p; p = parentAcrossShadow(p)) {
    const id = idOf.get(p);
    if (id !== undefined) return id;
  }
  return undefined;
}

/** The element carries a `title` with visible text (whitespace-only counts as none). */
function hasTitle(element: Element | null): boolean {
  return element !== null && (readTitleAttr(element) ?? '').trim() !== '';
}

/**
 * The structure of every element in the batch, keyed by its id, plus the
 * page's unregistered text blocks.
 */
export function collectStructure(live: ReadonlyArray<{ id: string; element: HTMLElement }>): {
  structure: Map<string, ElementStructure>;
  textBlocks: QualityTextBlock[];
  /**
   * True when the collector cut text blocks it would otherwise have read: ones
   * past `TEXT_BLOCK_SCREENS` viewport heights, or past `TEXT_BLOCK_CAP`.
   * Copy past the window is UNKNOWN to the metrics.
   */
  textBlocksTruncated: boolean;
} {
  return withVisibilityPass(() => {
    const idOf = new Map<Element, string>();
    for (const { id, element } of live) if (!idOf.has(element)) idOf.set(element, id);

    const scan = textScan(idOf);
    const { elements: blockEls, truncated: textBlocksTruncated } = findTextBlockElements(
      idOf,
      scan
    );
    const landmarkOf = landmarkResolver();
    const backdropOf = backdropResolver(live[0]?.element.ownerDocument ?? document);
    const groups = buildGroupIndex([...live.map((l) => l.element), ...blockEls], idOf, landmarkOf);

    const structure = new Map<string, ElementStructure>();
    const scrollerMemo = new Map<Element, boolean>();
    const vp = measuredViewport();
    for (const { id, element } of live) {
      if (structure.has(id)) continue;
      const tagName = element.tagName.toLowerCase();
      const role = scan.roleOf(element);
      const style = element.ownerDocument?.defaultView?.getComputedStyle(element);
      const verdict = renderVerdict(element, style);
      const text = isTextBearing(element, scan.roleOf)
        ? readScrubbedText(element, undefined, {
            normalizeWhitespace: true,
            maxLen: STRUCTURE_TEXT_MAX,
          })
        : undefined;
      structure.set(id, {
        tagName,
        role,
        parentId: nearestRegistered(element, idOf),
        visible: verdict.visible,
        hiddenReason: verdict.hiddenReason,
        occludedPct: verdict.occludedPct,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        textOverflow: style?.textOverflow || undefined,
        insideHorizontalScroller: insideHorizontalScroller(element, scrollerMemo, vp),
        holdsGridDirectly: holdsGridDirectly(element),
        fullValueRecovery: {
          // A non-blank own `title`, or an enclosing (or own) `<abbr>` with a
          // non-blank `title`: a blank one shows nothing on hover.
          title: hasTitle(element),
          abbr: hasTitle(element.closest('abbr')),
        },
        text: text ? String(text) : undefined,
        controlType:
          tagName === 'button' || tagName === 'input'
            ? (element.getAttribute('type') ?? '').toLowerCase()
            : undefined,
        // `computeRoleSafe` reports a recognised role lower-cased and trimmed.
        ariaLevel: role === 'heading' ? readAriaLevel(element) : undefined,
        group: groups.groupOf(element),
        landmark: landmarkOf(element),
        backdrop: backdropOf(element),
      });
    }

    const counters = new Map<string, number>();
    const textBlocks: QualityTextBlock[] = [];
    for (const el of blockEls) {
      const text = readScrubbedText(el, undefined, {
        normalizeWhitespace: true,
        maxLen: STRUCTURE_TEXT_MAX,
      });
      if (!text) continue;
      const tag = el.tagName.toLowerCase();
      const cls = el.classList.item(0);
      const base = cls ? `${tag}.${cls}` : tag;
      const n = (counters.get(base) ?? 0) + 1;
      counters.set(base, n);
      textBlocks.push({
        id: `dom:${base}#${n}`,
        tagName: tag,
        text: String(text),
        rect: rectOf(el),
        parentId: nearestRegistered(el, idOf),
        group: groups.groupOf(el),
        landmark: landmarkOf(el),
      });
    }
    return { structure, textBlocks, textBlocksTruncated };
  });
}

/**
 * A heading's `aria-level`, clamped to 1-6, when it parses; else undefined.
 * ARIA allows any integer >= 1, so a level above 6 is the deepest heading this
 * contract can say (6), not a missing level that would fall back to 2. Zero and
 * non-integers are invalid and read as absent.
 */
function readAriaLevel(el: Element): number | undefined {
  const raw = el.getAttribute('aria-level');
  if (raw === null || !/^\s*\d+\s*$/.test(raw)) return undefined;
  const n = parseInt(raw, 10);
  return n === 0 ? undefined : Math.min(n, 6);
}

/** Direct text of an element: its own text nodes, not its children's. */
function ownTextLength(el: Element): number {
  let n = 0;
  for (const node of Array.from(el.childNodes)) {
    // A text node's `data` is read only for its LENGTH here; the text itself
    // is read through `readScrubbedText` by the caller.
    if (node.nodeType === Node.TEXT_NODE) n += (node as Text).data.trim().length;
  }
  return n;
}

/**
 * Unregistered, rendered elements carrying at least `TEXT_BLOCK_MIN_CHARS` of
 * their own text within the first `TEXT_BLOCK_SCREENS` screens, in document
 * order. Skipped: an element inside a control; one inside, or wrapping, a
 * registered text-bearing element (whose text already counts — a wrapper's own
 * text is then not read at all, the trade against reading text twice); one
 * inside a registered phrasing element through phrasing elements only
 * (`PHRASING_TAGS`, with `TRANSPARENT_TAGS` continuing the run: such
 * descendants are its own text, not prose; a registered `<div>` pill is not
 * covered); one
 * inside a block already kept. Prose inside a registered flow container is
 * still collected. `truncated` is true when an element that
 * passed every one of those tests was cut only by the window (it starts at or
 * past `TEXT_BLOCK_SCREENS` viewport heights) or by `TEXT_BLOCK_CAP`.
 */
function findTextBlockElements(
  idOf: Map<Element, string>,
  scan: TextScan
): { elements: Element[]; truncated: boolean } {
  if (typeof document === 'undefined' || !document.body) return { elements: [], truncated: false };
  const limit = window.innerHeight * TEXT_BLOCK_SCREENS;
  const out: Element[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  let lastKept: Element | null = null;
  let truncated = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node as HTMLElement;
    // A block's text already includes every descendant's (document order puts
    // descendants right after their ancestor).
    if (lastKept?.contains(el)) continue;
    if (idOf.has(el) || el.closest(NON_TEXT_BLOCK)) continue;
    if (ownTextLength(el) < TEXT_BLOCK_MIN_CHARS) continue;
    if (scan.insideRegisteredText(el)) continue;
    // Its text would include a registered text element's, read on its own.
    if (scan.wrapsRegisteredText.has(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) continue;
    if (!renderVerdict(el, el.ownerDocument?.defaultView?.getComputedStyle(el)).visible) continue;
    // A real block, cut by the window or the cap: UNKNOWN to the metrics.
    if (rect.y >= limit || out.length >= TEXT_BLOCK_CAP) {
      truncated = true;
      if (out.length >= TEXT_BLOCK_CAP) break;
      continue;
    }
    out.push(el);
    lastKept = el;
  }
  return { elements: out, truncated };
}

/**
 * HTML phrasing elements whose descendants are their own text. By HTML's
 * content model a phrasing element holds only phrasing content, so whatever an
 * unregistered child of a registered one says (a pill's `<abbr>` or
 * `<strong>`) is part of that element's text, never a block of prose. Read by
 * tag, not by `display`: a `display:block` badge is still a phrasing span.
 */
const PHRASING_TAGS: ReadonlySet<string> = new Set([
  'span',
  'abbr',
  'strong',
  'em',
  'b',
  'i',
  'small',
  'mark',
  'time',
  'data',
  'code',
  'kbd',
  'samp',
  'var',
  'sub',
  'sup',
  'q',
  'cite',
  'dfn',
  's',
  'u',
  'bdi',
  'bdo',
  'output',
  'label',
  'ruby',
]);

/**
 * HTML's transparent elements that wrap text, `ins` and `del`: their content
 * model is their parent's, so inside phrasing content they are phrasing. Each
 * CONTINUES a phrasing run (a registered `<span>`'s `<del>` is that span's own
 * text) but never ANCHORS one: in flow content a `<del>` may hold a `<p>` or a
 * `<div>`, so a registered `<del>` is not read as a phrasing element.
 *
 * `a` is transparent too but is absent: `NON_TEXT_BLOCK` already excludes
 * everything inside an `<a>` before `insideRegisteredText` runs. Custom
 * elements stay out because their content model is unknown. Known limit: a
 * registered `<del>` inside phrasing content is phrasing there, yet it anchors
 * no run, so phrasing text inside it (a `<strong>` it holds) is still
 * collected as a block unless a registered phrasing ancestor covers the run.
 */
const TRANSPARENT_TAGS: ReadonlySet<string> = new Set(['ins', 'del']);

/** The element continues a phrasing run: a phrasing element, or a transparent one. */
function continuesPhrasingRun(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return PHRASING_TAGS.has(tag) || TRANSPARENT_TAGS.has(tag);
}

interface TextScan {
  /** `computeRoleSafe`, computed once per element within one collection. */
  roleOf(el: Element): string | undefined;
  /**
   * The element's text is already accounted for by a registered ancestor: a
   * registered text-bearing one (which reads it), or a registered PHRASING
   * element (`PHRASING_TAGS`) reached through phrasing elements only, whose
   * phrasing descendants are its own text (a `<div>`/`<p>` the DOM allowed
   * inside it, and anything below that, is still prose). A transparent element
   * (`TRANSPARENT_TAGS`: `ins`, `del`) continues such a run but never anchors
   * one: a registered `<del>` is not a registered phrasing element. A
   * registered flow container (`main`, `section`, `div`, ...) does not cover
   * its descendants: the prose inside it is still collected. Known limit: a
   * pill built as a registered `<div>` is a flow container and is not covered.
   */
  insideRegisteredText(el: Element): boolean;
  /** Every ancestor of a registered, text-bearing element. */
  wrapsRegisteredText: Set<Element>;
}

/**
 * Per-collection text helpers. The role memo lives for one collection only: a
 * role depends on attributes and ancestry a framework may patch between
 * reports.
 */
function textScan(idOf: Map<Element, string>): TextScan {
  const roles = new Map<Element, string | undefined>();
  const roleOf = (el: Element) => {
    if (!roles.has(el)) roles.set(el, computeRoleSafe(el));
    return roles.get(el);
  };
  const registeredText = new Set<Element>();
  for (const el of idOf.keys()) if (isTextBearing(el, roleOf)) registeredText.add(el);
  const wrapsRegisteredText = new Set<Element>();
  for (const el of registeredText) {
    for (let p = el.parentElement; p && !wrapsRegisteredText.has(p); p = p.parentElement)
      wrapsRegisteredText.add(p);
  }
  const registeredPhrasing = new Set<Element>();
  for (const el of idOf.keys())
    if (PHRASING_TAGS.has(el.tagName.toLowerCase())) registeredPhrasing.add(el);
  const insideRegisteredText = (el: Element) => {
    // A registered phrasing ancestor covers only a run of phrasing elements:
    // the DOM does not enforce HTML's content model, so a <div> or <p> placed
    // inside a registered <span> is still prose, and so is everything below it.
    // An <ins>/<del> continues the run (TRANSPARENT_TAGS).
    let phrasingRun = continuesPhrasingRun(el);
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (registeredText.has(p)) return true;
      if (phrasingRun && registeredPhrasing.has(p)) return true;
      if (!continuesPhrasingRun(p)) phrasingRun = false;
    }
    return false;
  };
  return { roleOf, insideRegisteredText, wrapsRegisteredText };
}

const CLIPS_X = new Set(['hidden', 'clip']);
const SCROLLS_X = new Set(['auto', 'scroll', 'overlay']);

/** The page's main landmark, by tag or role. */
export const isMainLandmark = (el: Element): boolean =>
  el.localName === 'main' || explicitAriaRole(el) === 'main';

/**
 * The element hides its x overflow, or is a horizontal scroller: it scrolls on
 * x and is not the page's main pane. A computed `auto` alone is not enough —
 * CSS computes `overflow-x: auto` for any `overflow-y: auto` pane, and a wide
 * child raises such a pane's `scrollWidth` too.
 */
function scrollsOrClipsX(el: Element, view: Window, vp: ViewportDimensions): boolean {
  const style = view.getComputedStyle(el);
  if (CLIPS_X.has(style.overflowX)) return true;
  if (!SCROLLS_X.has(style.overflowX) || el.scrollWidth <= el.clientWidth + 1) return false;
  // Scrolls on x. A container scrolling on both axes is a page's main pane
  // (a wide child forced it sideways) only when it fills most of the
  // viewport; a grid wrapper or a carousel scrolling on both axes is still a
  // scroller.
  if (CLIPS_X.has(style.overflowY) || el.scrollHeight <= el.clientHeight + 1) return true;
  return !isMainPane(
    {
      landmark: isMainLandmark(el),
      holdsGrid: holdsGridDirectly(el),
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
    },
    vp.width,
    vp.height
  );
}

/** A direct DOM child is a table or grid, registered or not. */
function holdsGridDirectly(el: Element): boolean {
  return Array.from(el.children).some((c) =>
    isGridElement(c.tagName.toLowerCase(), explicitAriaRole(c) ?? undefined)
  );
}

/**
 * Some ancestor below the page root scrolls or clips horizontally (a carousel,
 * a wide-table wrapper), registered or not: content past the viewport edge
 * inside it is not page overflow.
 */
function insideHorizontalScroller(
  el: Element,
  memo: Map<Element, boolean>,
  vp: ViewportDimensions
): boolean {
  const view = el.ownerDocument?.defaultView;
  if (!view) return false;
  const doc = el.ownerDocument;
  const p = el.parentElement;
  if (!p || p === doc.body || p === doc.documentElement) return false;
  const known = memo.get(p);
  if (known !== undefined) return known;
  const answer = scrollsOrClipsX(p, view, vp) || insideHorizontalScroller(p, memo, vp);
  memo.set(p, answer);
  return answer;
}

/**
 * The window's viewport with the page's scroll extent and offset, read from
 * the page's scroll container (`pageViewportContext`, which follows a
 * self-scrolling `<body>`). The extent is expressed as the viewport plus how
 * far the page scrolls past it, so a vertical scrollbar (in `innerWidth`, not
 * in `scrollWidth`) never reads as horizontal overflow.
 */
export function measuredViewport(): ViewportDimensions {
  const ctx = pageViewportContext();
  const root =
    ctx.container === 'viewport'
      ? document.documentElement
      : ((document.body as HTMLElement | null) ?? document.documentElement);
  return {
    width: ctx.viewportWidth,
    height: ctx.viewportHeight,
    documentWidth: ctx.viewportWidth + Math.max(0, root.scrollWidth - root.clientWidth),
    documentHeight: ctx.viewportHeight + Math.max(0, root.scrollHeight - root.clientHeight),
    scrollX: ctx.scrollX,
    scrollY: ctx.scrollY,
  };
}

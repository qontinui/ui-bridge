/**
 * The texts a page shows, and what the place of each says about who speaks:
 * the page itself (an alert, a status region) or its content (a row, an
 * article). Read in the page, in one walk, for page health only.
 *
 * The registry cannot answer this: an alert has an entry only when its app gave
 * it one, and a text without an entry is not in a snapshot at all.
 */

import { explicitAriaRole } from '../core/aria-role';
import { isHiddenVisibility } from '../core/element-state';
import { isGeometryRow } from '../core/geometry-element';
import { INSPECTOR_PANEL_ATTR } from '../core/inspector-panel';
import { BRIDGE_REDACT_ATTR, scrubContent } from '../core/redaction';
import type { RegisteredElement } from '../core/types';
import { landmarkOfRole, landmarkOfTag } from '../density/structure';
import { collectPageWords, type PageText, type PageWords } from '../server/page-words';
import { renderedChildren, styleOf } from './design-paint';

/** The text in them, if any, is never shown, and they are no content themselves. */
const SILENT = new Set(
  'script style noscript template head title desc defs metadata option datalist progress meter'.split(
    ' '
  )
);
/** Shown, but without a text that could be read. */
const PICTURES = new Set('canvas video audio iframe object embed'.split(' '));
const FIELDS = new Set(['input', 'textarea', 'select']);
const BUTTON_TYPES = new Set(['button', 'submit', 'reset', 'image']);

const CONTROL_TAGS = new Set(['a', 'button', 'summary']);
const CONTROL_ROLES = new Set('button link tab menuitem option switch checkbox radio'.split(' '));

const DATA_TAGS = new Set('li dt dd tr article blockquote pre figure'.split(' '));
const DATA_ROLES = new Set(
  'listitem row article feed log timer marquee option treeitem'.split(' ')
);

/** A box this small shows nothing: a text for screen readers, a closed panel. */
const TINY_PX = 2;
/** A live region with more texts holds content. With fewer it is one message. */
const MAX_STATUS_TEXTS = 3;
/** A column at the left edge, at most this wide and at least this high, is a sidebar. */
const SIDEBAR_MAX_WIDTH = 1 / 3;
const SIDEBAR_MIN_HEIGHT = 1 / 2;
const SIDEBAR_MAX_LEFT_PX = 8;

interface Region {
  kind: 'alert' | 'status';
  id: number;
  /** The region around it. */
  outer: Region | null;
  /** The region itself stands in a row, an article or the like. */
  inData: boolean;
  /** How many texts it has that are not controls. */
  texts: number;
}

/** What the elements around a text say about it. */
interface Place {
  region: Region | null;
  data: boolean;
  heading: boolean;
  /** The control around it, which counts its texts. */
  control: { texts: number } | null;
  /** In a landmark that is not the main one, or in a table's footer. */
  frame: boolean;
  main: boolean;
  /** The box of the column at the left edge it stands in. */
  sidebar: DOMRect | null;
  /** The nearest box around it. */
  box: DOMRect;
  redacted: boolean;
  /** The tags above, outermost first. */
  above: readonly string[];
}

interface FoundText {
  text: string | null;
  place: Place;
}

/** What stands in one box up to the next box in it. */
interface Run {
  place: Place;
  /** `link`: the place inside an inline link, which is part of the sentence. */
  pieces: Array<{ text: string; link: Place | null }>;
}

const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

class PageWalk {
  readonly found: FoundText[] = [];
  private regions = 0;
  private readonly bodyRows = new Map<Element, number>();

  constructor(private readonly view: Window) {}

  /** Walk what `el` holds. `run` is the sentence around it when `el` is part of one. */
  walk(el: Element, style: CSSStyleDeclaration, place: Place, outer: Run | null): void {
    const run: Run = outer ?? { place, pieces: [] };
    const shown = !isHiddenVisibility(style.visibility);
    for (const child of renderedChildren(el)) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (shown) this.hear(child as Text, el, place, run);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        this.visit(child as Element, place, run);
      }
    }
    if (!outer) this.flush(run);
  }

  private hear(node: Text, el: Element, place: Place, run: Run): void {
    if (place.redacted) {
      if (node.data.trim()) this.found.push({ text: null, place });
      return;
    }
    const text = scrubContent(node.data, el as HTMLElement);
    if (text) run.pieces.push({ text, link: place.control === run.place.control ? null : place });
  }

  private visit(el: Element, parent: Place, run: Run): void {
    const tag = el.localName;
    if (SILENT.has(tag) || el.hasAttribute(INSPECTOR_PANEL_ATTR)) return;
    const style = styleOf(el);
    if (!style || style.display === 'none' || parseFloat(style.opacity) === 0) return;
    if (tag === 'br') {
      run.pieces.push({ text: ' ', link: null });
      return;
    }
    const isInline = style.display === 'inline' || style.display === 'contents';
    const isMute = PICTURES.has(tag) || isField(el) || isClosed(el);
    const box = isInline && !isMute ? null : el.getBoundingClientRect();
    if (box && showsNothing(box, style, this.view)) return;

    const place = this.placeOf(el, parent, box);
    if (isMute) {
      // An empty router outlet or a frame without a size shows nothing.
      if (!isHiddenVisibility(style.visibility) && !isTiny(place.box))
        this.found.push({ text: null, place });
      return;
    }
    if (FIELDS.has(tag)) return;
    if (isInline && place.region === parent.region && place.data === parent.data) {
      this.walk(el, style, place, run);
      return;
    }
    this.flush(run);
    this.walk(el, style, place, null);
  }

  private flush(run: Run): void {
    const pieces = run.pieces.splice(0);
    const spoken = pieces.some((p) => !p.link && SAYS_SOMETHING.test(p.text));
    if (spoken) this.say(pieces.map((p) => p.text).join(''), run.place);
    else {
      // Links only: each speaks for itself.
      const links = new Map<Place['control'], { text: string; place: Place }>();
      for (const { text, link } of pieces) {
        if (!link) continue;
        const entry = links.get(link.control);
        if (entry) entry.text += text;
        else links.set(link.control, { text, place: link });
      }
      for (const { text, place } of links.values()) this.say(text, place);
    }
  }

  private say(raw: string, place: Place): void {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!SAYS_SOMETHING.test(text)) return;
    if (place.control) place.control.texts++;
    else for (let r = place.region; r; r = r.outer) r.texts++;
    this.found.push({ text, place });
  }

  private placeOf(el: Element, parent: Place, box: DOMRect | null): Place {
    const tag = el.localName;
    const role = explicitAriaRole(el);
    const landmark = role !== null ? landmarkOfRole(role) : landmarkOfTag(tag, parent.above, true);
    const region = this.regionOf(el, role, parent);
    // An element that is a live region and a list item is read as the region.
    const isRegion = region !== parent.region;
    const isControl = role !== null ? CONTROL_ROLES.has(role) : CONTROL_TAGS.has(tag);
    return {
      region,
      data: parent.data || (!isRegion && this.isData(el, tag, role)),
      heading: parent.heading || isHeading(el, tag, role),
      control: parent.control ?? (isControl ? { texts: 0 } : null),
      frame: parent.frame || tag === 'tfoot' || (landmark !== null && landmark !== 'main'),
      main: parent.main || landmark === 'main',
      sidebar: parent.sidebar ?? (box !== null && isColumn(box, this.view) ? box : null),
      box: box ?? parent.box,
      redacted: parent.redacted || el.getAttribute(BRIDGE_REDACT_ATTR) === 'true',
      above: [...parent.above, tag],
    };
  }

  /** The alert or live region a text in `el` belongs to. An alert outranks what is around it. */
  private regionOf(el: Element, role: string | null, parent: Place): Region | null {
    if (parent.region?.kind === 'alert') return parent.region;
    const live = el.getAttribute('aria-live')?.trim().toLowerCase();
    const opens = (kind: Region['kind']): Region => ({
      kind,
      id: this.regions++,
      outer: parent.region,
      inData: parent.data,
      texts: 0,
    });
    if (role === 'alert') return opens('alert');
    if (live === 'off') return parent.region;
    if (role !== null && DATA_ROLES.has(role)) return parent.region;
    const isStatus = role === 'status' || (role === null && el.localName === 'output');
    return isStatus || live === 'polite' || live === 'assertive' ? opens('status') : parent.region;
  }

  private isData(el: Element, tag: string, role: string | null): boolean {
    const isRow = role !== null ? role === 'row' : tag === 'tr';
    if (isRow && this.isOnlyCell(el)) return false;
    return role !== null ? DATA_ROLES.has(role) : DATA_TAGS.has(tag);
  }

  /** The table's only body row, with a single cell: "Loading…", "Could not load the list". */
  private isOnlyCell(row: Element): boolean {
    if (row.children.length !== 1) return false;
    const table = row.closest('table, [role="table"], [role="grid"], [role="treegrid"]');
    if (!table) return false;
    let rows = this.bodyRows.get(table);
    if (rows === undefined) {
      rows = Array.from(table.querySelectorAll('tr, [role="row"]')).filter(
        (r) => !isHeaderRow(r) && !r.closest('tfoot')
      ).length;
      this.bodyRows.set(table, rows);
    }
    return rows === 1;
  }
}

const isHeaderCell = (cell: Element): boolean =>
  cell.localName === 'th' || explicitAriaRole(cell) === 'columnheader';

const isHeaderRow = (row: Element): boolean => Array.from(row.children).every(isHeaderCell);

function isHeading(el: Element, tag: string, role: string | null): boolean {
  if (role !== null) return role === 'heading' || role === 'columnheader';
  if (/^h[1-6]$/.test(tag)) return true;
  return tag === 'th' && el.parentElement !== null && isHeaderRow(el.parentElement);
}

/** Somebody writes or chooses here. What stands in it is never read. */
function isField(el: Element): boolean {
  if (FIELDS.has(el.localName)) {
    const type = (el as HTMLInputElement).type;
    return type !== 'hidden' && !BUTTON_TYPES.has(type);
  }
  return (el as HTMLElement).isContentEditable === true;
}

/** A component that keeps what it shows to itself. */
const isClosed = (el: Element): boolean =>
  el.localName.includes('-') && !el.shadowRoot && el.childNodes.length === 0;

const isTiny = (box: DOMRect): boolean => box.width <= TINY_PX || box.height <= TINY_PX;

function showsNothing(box: DOMRect, style: CSSStyleDeclaration, view: Window): boolean {
  if (isTiny(box) && /hidden|clip/.test(style.overflow)) return true;
  if (/^rect\((0(px)?[ ,]*){4}\)$/.test(style.clip)) return true;
  if (/^inset\((50|100)%/.test(style.clipPath)) return true;
  // Moved out of the page to the left, where nobody can scroll to.
  return box.width > 0 && box.right + view.scrollX <= 0;
}

function isColumn(box: DOMRect, view: Window): boolean {
  return (
    box.width > 0 &&
    box.left <= SIDEBAR_MAX_LEFT_PX &&
    box.width <= view.innerWidth * SIDEBAR_MAX_WIDTH &&
    box.height >= view.innerHeight * SIDEBAR_MIN_HEIGHT
  );
}

/** The alert, or the outermost live region small enough to be one message. */
function messageOf(place: Place): Region | null {
  if (place.region?.kind === 'alert') return place.region;
  let message: Region | null = null;
  for (let r = place.region; r; r = r.outer) if (r.texts <= MAX_STATUS_TEXTS) message = r;
  return message;
}

function signOf({ data, control }: Place, message: Region | null): PageText['sign'] {
  if (message?.kind === 'alert') return 'alert';
  // A control with several texts is a row or a card one can press.
  if (data && (!message || message.inData)) return 'data';
  if (control && control.texts > 1) return 'data';
  return message ? 'status' : null;
}

/** The columns at the left edge that have something of the page on their right. */
function sidebarsOf(found: readonly FoundText[]): Set<DOMRect | null> {
  const columns = new Set(found.map((f) => f.place.sidebar));
  columns.delete(null);
  for (const column of columns) {
    const isBeside = ({ place: { sidebar, frame, box } }: FoundText): boolean =>
      !sidebar &&
      !frame &&
      box.left >= (column?.right ?? 0) - 1 &&
      box.top < (column?.bottom ?? 0) &&
      box.bottom > (column?.top ?? 0);
    if (!found.some(isBeside)) columns.delete(column);
  }
  return columns;
}

/** The texts of the page `root` belongs to, in its order. */
export function readPageTexts(root: HTMLElement): PageText[] {
  const view = root.ownerDocument.defaultView;
  const style = styleOf(root);
  if (!view || !style || style.display === 'none') return [];
  const walk = new PageWalk(view);
  const place: Place = {
    region: null,
    data: false,
    heading: false,
    control: null,
    frame: false,
    main: false,
    sidebar: null,
    box: root.getBoundingClientRect(),
    redacted: root.closest(`[${BRIDGE_REDACT_ATTR}="true"]`) !== null,
    above: [],
  };
  walk.walk(root, style, place, null);

  const { found } = walk;
  const hasMain = found.some((f) => f.place.main);
  const sidebars = hasMain ? new Set() : sidebarsOf(found);
  return found.map(({ text, place: p }) => {
    const message = messageOf(p);
    const sign = signOf(p, message);
    const signed = sign === 'alert' || sign === 'status';
    return {
      text,
      sign,
      ...(signed && message ? { region: message.id } : {}),
      heading: p.heading,
      control: p.control !== null && p.control.texts <= 1,
      aside: p.frame || (hasMain ? !p.main : sidebars.has(p.sidebar)),
    };
  });
}

/**
 * What the page says about itself, or `null` where there is no page to read.
 * `entries`: the registry's. Those drawn on a canvas have no node to walk to,
 * so their texts are added here, as content.
 */
export function readPageWords(entries: readonly unknown[] = []): PageWords | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const texts = readPageTexts(document.body);
  for (const entry of entries) {
    if (!isGeometryRow(entry)) continue;
    const { visible, textContent } = (entry as RegisteredElement).getState();
    if (visible && textContent) texts.push({ text: textContent, sign: 'data' });
  }
  return collectPageWords(texts);
}

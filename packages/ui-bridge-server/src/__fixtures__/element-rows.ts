/**
 * Test-only typed element rows for this package (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Each builder returns the FULL declared type with no cast, so a test row
 * type-checks against `DiscoveredElement` / `ControlSnapshot['elements']` as
 * they are declared: when either gains a required member, every row built
 * here fails to compile in one place instead of hiding behind an
 * `as unknown as DiscoveredElement` at each call site.
 *
 * Excluded from the declaration build (`tsconfig.build.json`): it ships
 * nowhere.
 */

import type { ControlSnapshot, DiscoveredElement } from '@qontinui/ui-bridge/control';

/** The §4.6 `Scrubbed<string>` brand the wire rows' text fields carry. */
export type ScrubbedText = NonNullable<DiscoveredElement['label']>;

/** One element's state, as both wire rows declare it. */
export type ElementRowState = DiscoveredElement['state'];

/**
 * `text` as an already-scrubbed wire string. `@qontinui/ui-bridge` mints the
 * brand only inside its `core/redaction` module (module-private symbol, no
 * public minter), and the scrub itself needs a live DOM element; these rows
 * stand in for rows that already crossed the wire, whose text the producer
 * scrubbed. No row built here sits inside a redaction boundary, so the
 * producer's scrub would have returned `text` unchanged.
 */
export function scrubbedText(text: string): ScrubbedText {
  // type-boundary: a deliberately forged brand — the subject is text that already crossed the wire scrubbed, and core mints `ScrubbedText` only inside `core/redaction`
  return text as ScrubbedText;
}

/** A visible, enabled, unfocused state with a zero rect at the origin. */
export function makeElementState(overrides: Partial<ElementRowState> = {}): ElementRowState {
  return {
    visible: true,
    enabled: true,
    disabled: false,
    ariaDisabled: false,
    ariaBusy: false,
    focused: false,
    rect: { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 },
    ...overrides,
  };
}

/**
 * A row that is both a `DiscoveredElement` (what `RegistryLike.getAllElements`
 * serves) and a `ControlSnapshot` element (what `createSnapshot` serves), so
 * one row can sit in both.
 */
export type ElementRow = DiscoveredElement & ControlSnapshot['elements'][number];

/**
 * A registered, mounted `button` row with id `id`, a `click` action and a
 * {@link makeElementState} state; `overrides` replaces any member.
 */
export function makeElementRow(id: string, overrides: Partial<ElementRow> = {}): ElementRow {
  return {
    id,
    type: 'button',
    tagName: 'button',
    actions: ['click'],
    registered: true,
    registeredAt: 0,
    mounted: true,
    state: makeElementState(),
    ...overrides,
  };
}

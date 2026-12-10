/**
 * The `ai/` readers of an element's role read it by the one role rule
 * (`core/aria-role`): the first recognised token wins and matching is ASCII
 * case-insensitive, so `x-custom Link` is a link and `LIN\u212A` (KELVIN SIGN)
 * is not. Each of these sites used to fold the raw role with a Unicode
 * `toLowerCase`, which applies no token rule and folds the KELVIN SIGN to `k`.
 *
 * Plan: 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 3).
 */

import { describe, expect, it } from 'vitest';
import type { AIDiscoveredElement } from './types';
import type { DiscoveredElement } from '../control/types';
import type { ElementState } from '../core/types';
import { scrubContentRequired, verdictOf } from '../core/redaction';
import { makeElementState } from '../core/__fixtures__/element-builders';
import { isNavigationElement } from './navigation-map';
import { classifyRegionType } from './region-segmentation';
import { matchElements } from './cross-app-diff';
import { SearchEngine } from './search-engine';
import { extractStructuredData } from './table-extraction';

// Text fields are minted through the real §4.6 scrubber with the verdict an
// element outside any redaction boundary gets, exactly as production mints them.
const NOT_REDACTED = verdictOf(document.createElement('div'));

/** The eight-field `ElementState` rect of an `x, y, width, height` box. */
function rect(x: number, y: number, width: number, height: number): ElementState['rect'] {
  return { x, y, width, height, top: y, right: x + width, bottom: y + height, left: x };
}

function aiElement(fields: Partial<AIDiscoveredElement>): AIDiscoveredElement {
  return {
    id: 'el',
    type: 'custom',
    tagName: 'div',
    actions: [],
    registered: true,
    state: makeElementState({ rect: rect(100, 100, 80, 30) }),
    description: scrubContentRequired('', NOT_REDACTED),
    aliases: [],
    suggestedActions: [],
    ...fields,
  };
}

describe('navigation-map isNavigationElement', () => {
  it('a token-list role is read by its first recognised token', () => {
    expect(isNavigationElement(aiElement({ role: 'x-custom Link' }))).toBe(true);
  });

  it('a KELVIN SIGN is not folded to k, so LIN\\u212A is not a link', () => {
    expect(isNavigationElement(aiElement({ role: 'LIN\u212A' }))).toBe(false);
  });
});

describe('region-segmentation classifyRegionType', () => {
  it('a token-list role is read by its first recognised token', () => {
    expect(classifyRegionType(aiElement({ role: 'x-custom Navigation' }), 0.5, 0.5)).toEqual({
      type: 'navigation',
      confidence: 0.95,
    });
  });

  it('an unrecognised role stays matchable as written (nav)', () => {
    expect(classifyRegionType(aiElement({ role: 'NAV' }), 0.5, 0.5).type).toBe('navigation');
  });
});

describe('cross-app-diff matchElements', () => {
  it('pairs two elements whose roles name the same first recognised token', () => {
    const pairs = matchElements(
      [aiElement({ id: 'src', role: 'Button' })],
      [aiElement({ id: 'tgt', role: 'x-custom button' })]
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({
      sourceId: 'src',
      targetId: 'tgt',
      matchStrategy: 'role-position',
    });
  });
});

describe('search-engine role inference from the kind', () => {
  function row(id: string, type: string, tagName: string): DiscoveredElement {
    return {
      id,
      type,
      label: scrubContentRequired(id, NOT_REDACTED),
      tagName,
      actions: ['click'],
      registered: false,
      state: makeElementState({
        textContent: scrubContentRequired('', NOT_REDACTED),
        rect: rect(0, 0, 100, 30),
      }),
    };
  }

  function roleScore(element: DiscoveredElement, role: string): number | undefined {
    const engine = new SearchEngine();
    const response = engine.search({ role }, [element]);
    return response.results.find((r) => r.element.id === element.id)?.scores.role;
  }

  it('an input kind with no role is inferred a textbox, by the kind map', () => {
    expect(roleScore(row('field', 'input', 'div'), 'textbox')).toBe(0.8);
  });

  // This pins the fallback for a type that is not a kind (`ariaRoleFromAttr`
  // on the type): it fails if the fallback is removed and the kind map alone
  // is read. It is not a regression test of the old fold — the base's
  // `type.toLowerCase()` passed it too.
  it('a type that names an ARIA role itself (a content heading) is inferred that role', () => {
    expect(roleScore(row('title', 'heading', 'div'), 'heading')).toBe(0.8);
  });
});

describe('table-extraction extractStructuredData list candidates', () => {
  it('a token-list role is read by its first recognised token', () => {
    const items = [0, 1, 2].map((i) =>
      aiElement({
        id: `opt${i}`,
        role: 'x-custom Option',
        state: makeElementState({
          textContent: scrubContentRequired(`Option ${i}`, NOT_REDACTED),
          rect: rect(10, 100 + i * 40, 80, 30),
        }),
      })
    );
    expect(extractStructuredData(items).lists).toHaveLength(1);
  });
});

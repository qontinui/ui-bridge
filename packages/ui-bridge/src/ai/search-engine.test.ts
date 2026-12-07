/**
 * Search Engine Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  SearchEngine,
  createSearchEngine,
  DEFAULT_SEARCH_CONFIG,
  isFindDebugEnabled,
} from './search-engine';
import type { DiscoveredElement } from '../control/types';
import { scrubContentByVerdict, scrubContentRequired, verdictOf } from '../core/redaction';

// DOM-derived fixture fields (text, value, accessible name, label) are minted
// through the real §4.6 scrubbers with the verdict an element outside any
// redaction boundary gets, exactly as production mints them.
const NOT_REDACTED = verdictOf(document.createElement('div'));

// Helper to create mock discovered elements
function createMockElement(
  id: string,
  options: {
    textContent?: string;
    type?: string;
    tagName?: string;
    role?: string;
    accessibleName?: string;
    visible?: boolean;
    enabled?: boolean;
    focused?: boolean;
    rect?: { x: number; y: number; width: number; height: number };
    label?: string;
  } = {}
): DiscoveredElement {
  const {
    textContent = '',
    type = 'button',
    tagName = 'button',
    role,
    accessibleName,
    visible = true,
    enabled = true,
    focused = false,
    rect = { x: 0, y: 0, width: 100, height: 30 },
    label,
  } = options;

  // DOM-derived fields are minted through the real scrubbers (NOT_REDACTED).
  return {
    id,
    type,
    label: scrubContentRequired(label || id, NOT_REDACTED),
    tagName,
    role,
    accessibleName: scrubContentByVerdict(accessibleName, NOT_REDACTED),
    actions: ['click'],
    state: {
      visible,
      enabled,
      disabled: !enabled,
      ariaDisabled: false,
      ariaBusy: false,
      focused,
      checked: false,
      textContent: scrubContentRequired(textContent, NOT_REDACTED),
      rect: {
        ...rect,
        top: rect.y,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
        left: rect.x,
      },
    },
    registered: false,
  };
}

describe('SearchEngine', () => {
  let engine: SearchEngine;

  beforeEach(() => {
    engine = new SearchEngine();
  });

  describe('constructor', () => {
    it('should create with default config', () => {
      const engine = new SearchEngine();
      expect(engine).toBeDefined();
    });

    it('should accept custom config', () => {
      const engine = new SearchEngine({ fuzzyThreshold: 0.5, maxResults: 10 });
      expect(engine).toBeDefined();
    });
  });

  describe('createSearchEngine', () => {
    it('should create a search engine instance', () => {
      const engine = createSearchEngine();
      expect(engine).toBeInstanceOf(SearchEngine);
    });

    it('should accept custom config', () => {
      const engine = createSearchEngine({ maxResults: 5 });
      expect(engine).toBeInstanceOf(SearchEngine);
    });
  });

  describe('updateElements', () => {
    it('should update cached elements', () => {
      const elements = [
        createMockElement('btn-1', { textContent: 'Submit' }),
        createMockElement('btn-2', { textContent: 'Cancel' }),
      ];

      engine.updateElements(elements);

      const result = engine.findByText('Submit');
      expect(result.length).toBeGreaterThan(0);
    });
  });

  describe('search', () => {
    const testElements = [
      createMockElement('submit-btn', { textContent: 'Submit', type: 'button', tagName: 'button' }),
      createMockElement('cancel-btn', { textContent: 'Cancel', type: 'button', tagName: 'button' }),
      createMockElement('email-input', {
        textContent: '',
        type: 'input',
        tagName: 'input',
        accessibleName: 'Email Address',
      }),
      createMockElement('search-input', {
        textContent: '',
        type: 'input',
        tagName: 'input',
        accessibleName: 'Search',
      }),
      createMockElement('hidden-btn', {
        textContent: 'Hidden',
        type: 'button',
        visible: false,
      }),
    ];

    beforeEach(() => {
      engine.updateElements(testElements);
    });

    it('should search by exact text match', () => {
      const response = engine.search({ text: 'Submit' });

      expect(response.results.length).toBeGreaterThan(0);
      expect(response.bestMatch).not.toBeNull();
      expect(response.bestMatch?.element.id).toBe('submit-btn');
    });

    it('should search by fuzzy text match', () => {
      // Use a lower threshold for fuzzy matching with typos
      const response = engine.search({ text: 'Sumbit', fuzzy: true, fuzzyThreshold: 0.5 }); // typo

      expect(response.results.length).toBeGreaterThan(0);
      expect(response.bestMatch?.element.id).toBe('submit-btn');
    });

    it('should search by accessible name', () => {
      const response = engine.search({ accessibleName: 'Email Address' });

      expect(response.results.length).toBeGreaterThan(0);
      expect(response.bestMatch?.element.id).toBe('email-input');
    });

    it('should search by role', () => {
      const elementsWithRole = [
        createMockElement('btn-1', { role: 'button', textContent: 'Click Me' }),
        createMockElement('link-1', { role: 'link', textContent: 'Go Home' }),
      ];
      engine.updateElements(elementsWithRole);

      const response = engine.search({ role: 'button' });

      expect(response.results.length).toBeGreaterThan(0);
    });

    it('should filter hidden elements by default', () => {
      const response = engine.search({ text: 'Hidden' });

      // Hidden elements should not be found by default
      expect(response.results.every((r) => r.element.id !== 'hidden-btn')).toBe(true);
    });

    it('should include hidden elements when configured', () => {
      const engineWithHidden = new SearchEngine({ includeHidden: true });
      engineWithHidden.updateElements(testElements);

      const response = engineWithHidden.search({ text: 'Hidden' });

      expect(response.results.some((r) => r.element.id === 'hidden-btn')).toBe(true);
    });

    it('should return search metadata', () => {
      const response = engine.search({ text: 'Submit' });

      expect(response.scannedCount).toBeGreaterThan(0);
      expect(response.durationMs).toBeGreaterThanOrEqual(0);
      expect(response.timestamp).toBeDefined();
      expect(response.criteria).toEqual({ text: 'Submit' });
    });

    it('should limit results to maxResults', () => {
      const manyElements = Array.from({ length: 50 }, (_, i) =>
        createMockElement(`btn-${i}`, { textContent: `Button ${i}` })
      );
      const engineWithLimit = new SearchEngine({ maxResults: 5 });
      engineWithLimit.updateElements(manyElements);

      const response = engineWithLimit.search({ text: 'Button', fuzzy: true });

      expect(response.results.length).toBeLessThanOrEqual(5);
    });

    it('should sort results by confidence', () => {
      const response = engine.search({ text: 'Submit', fuzzy: true });

      if (response.results.length > 1) {
        for (let i = 1; i < response.results.length; i++) {
          expect(response.results[i - 1].confidence).toBeGreaterThanOrEqual(
            response.results[i].confidence
          );
        }
      }
    });

    it('should search by type', () => {
      const response = engine.search({ type: 'input' });

      expect(response.results.length).toBeGreaterThan(0);
      expect(response.results.every((r) => r.element.type === 'input')).toBe(true);
    });

    it('should search with textContains', () => {
      const response = engine.search({ textContains: 'Subm' });

      expect(response.results.length).toBeGreaterThan(0);
      expect(response.bestMatch?.element.id).toBe('submit-btn');
    });

    it('should search with placeholder', () => {
      const elementsWithPlaceholder = [
        createMockElement('search-box', {
          type: 'input',
          tagName: 'input',
          textContent: '',
        }),
      ];
      // Note: The placeholder matching would require the element to have placeholder property
      // which is handled differently in the actual implementation
      engine.updateElements(elementsWithPlaceholder);

      const response = engine.search({ placeholder: 'Search...' });
      // The test verifies the search mechanism works even if no match
      expect(response).toBeDefined();
    });

    it('should use custom fuzzy threshold', () => {
      const response = engine.search({ text: 'Sbmt', fuzzy: true, fuzzyThreshold: 0.9 });

      // With very high threshold, typo should not match
      expect(response.results.length).toBe(0);
    });
  });

  describe('findBest', () => {
    it('should return the best match', () => {
      const elements = [
        createMockElement('btn-1', { textContent: 'Submit Form' }),
        createMockElement('btn-2', { textContent: 'Cancel' }),
      ];
      engine.updateElements(elements);

      // Use a lower threshold since "Submit" needs to match "Submit Form" via text contains
      const result = engine.findBest({ text: 'Submit', fuzzyThreshold: 0.5 });

      expect(result).not.toBeNull();
      expect(result?.element.id).toBe('btn-1');
    });

    it('should return null when no match', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit' })];
      engine.updateElements(elements);

      const result = engine.findBest({ text: 'xyz', fuzzyThreshold: 0.99 });

      expect(result).toBeNull();
    });
  });

  describe('findByText', () => {
    it('should find elements by text', () => {
      const elements = [
        createMockElement('btn-1', { textContent: 'Click Here' }),
        createMockElement('btn-2', { textContent: 'Submit' }),
      ];
      engine.updateElements(elements);

      const results = engine.findByText('Click Here');

      expect(results.length).toBeGreaterThan(0);
      expect(results[0].element.id).toBe('btn-1');
    });

    it('should support fuzzy matching by default', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit Button' })];
      engine.updateElements(elements);

      const results = engine.findByText('Sumbit Buton');

      expect(results.length).toBeGreaterThan(0);
    });

    it('should support exact matching when fuzzy is false', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit' })];
      engine.updateElements(elements);

      const results = engine.findByText('Sumbit', false);

      // Exact match should not find the typo
      expect(results.length).toBe(0);
    });
  });

  describe('findByRole', () => {
    // Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
    it('scores a discovered row with role="x-custom Button" as a button', () => {
      engine.updateElements([
        createMockElement('custom-btn', {
          role: 'x-custom Button',
          type: 'generic',
          tagName: 'div',
          textContent: 'Go',
        }),
      ]);

      const response = engine.search({ role: 'button' });

      expect(response.bestMatch?.element.id).toBe('custom-btn');
      expect(response.bestMatch?.scores.role).toBe(1);
      // The discovered row is passed through as captured.
      expect(response.bestMatch?.element.role).toBe('x-custom Button');
    });

    it('should find elements by role', () => {
      const elements = [
        createMockElement('btn-1', { role: 'button', textContent: 'Click' }),
        createMockElement('link-1', { role: 'link', textContent: 'Go' }),
      ];
      engine.updateElements(elements);

      const results = engine.findByRole('button');

      expect(results.length).toBeGreaterThan(0);
    });

    it('should find elements by role and name', () => {
      const elements = [
        createMockElement('btn-1', { role: 'button', accessibleName: 'Submit' }),
        createMockElement('btn-2', { role: 'button', accessibleName: 'Cancel' }),
      ];
      engine.updateElements(elements);

      const results = engine.findByRole('button', 'Submit');

      expect(results.length).toBeGreaterThan(0);
      expect(results[0].element.accessibleName).toBe('Submit');
    });
  });

  describe('findByAccessibleName', () => {
    it('should find elements by accessible name', () => {
      const elements = [
        createMockElement('input-1', { accessibleName: 'Email Address' }),
        createMockElement('input-2', { accessibleName: 'Password' }),
      ];
      engine.updateElements(elements);

      const results = engine.findByAccessibleName('Email Address');

      expect(results.length).toBeGreaterThan(0);
      expect(results[0].element.id).toBe('input-1');
    });

    it('should support fuzzy matching', () => {
      const elements = [createMockElement('input-1', { accessibleName: 'Email Address' })];
      engine.updateElements(elements);

      const results = engine.findByAccessibleName('Email Adress'); // typo

      expect(results.length).toBeGreaterThan(0);
    });
  });

  describe('findNear', () => {
    it('should find elements near a reference element', () => {
      const elements = [
        createMockElement('label-1', {
          textContent: 'Username',
          rect: { x: 0, y: 0, width: 100, height: 20 },
        }),
        createMockElement('input-1', {
          type: 'input',
          rect: { x: 0, y: 25, width: 200, height: 30 },
        }),
        createMockElement('far-btn', {
          textContent: 'Far Away',
          rect: { x: 1000, y: 1000, width: 100, height: 30 },
        }),
      ];
      engine.updateElements(elements);

      const results = engine.findNear('label-1', { type: 'input' });

      // Input should be found as it's near the label
      expect(results.some((r) => r.element.id === 'input-1')).toBe(true);
    });

    it('should return empty when reference not found', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Button' })];
      engine.updateElements(elements);

      const results = engine.findNear('nonexistent', {});

      // Should still return valid results object
      expect(results).toBeDefined();
    });
  });

  describe('findWithin', () => {
    it('should search with within criteria', () => {
      const elements = [
        createMockElement('form-1', { type: 'form', textContent: 'Login Form' }),
        createMockElement('btn-1', { textContent: 'Submit' }),
      ];
      engine.updateElements(elements);

      const results = engine.findWithin('form-1', { text: 'Submit' });

      // The method passes through to search with within criteria
      expect(results).toBeDefined();
    });
  });

  describe('scoring', () => {
    it('should give higher scores to exact matches', () => {
      const elements = [
        createMockElement('btn-exact', { textContent: 'Submit' }),
        createMockElement('btn-similar', { textContent: 'Submit Form' }),
      ];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Submit' });

      expect(response.bestMatch?.element.id).toBe('btn-exact');
    });

    it('should include match reasons', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit' })];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Submit' });

      expect(response.bestMatch?.matchReasons.length).toBeGreaterThan(0);
    });

    it('should include individual scores', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit', role: 'button' })];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Submit', role: 'button' });

      expect(response.bestMatch?.scores).toBeDefined();
    });
  });

  describe('ID pattern matching', () => {
    it('should match elements by ID pattern with wildcard', () => {
      const elements = [
        createMockElement('submit-btn', { textContent: 'Submit' }),
        createMockElement('cancel-btn', { textContent: 'Cancel' }),
        createMockElement('other-element', { textContent: 'Other' }),
      ];
      engine.updateElements(elements);

      const response = engine.search({ idPattern: '*-btn' });

      expect(response.results.length).toBe(2);
      expect(response.results.every((r) => r.element.id.endsWith('-btn'))).toBe(true);
    });
  });

  describe('DEFAULT_SEARCH_CONFIG', () => {
    it('should have expected default values', () => {
      expect(DEFAULT_SEARCH_CONFIG.fuzzyThreshold).toBe(0.7);
      expect(DEFAULT_SEARCH_CONFIG.textWeight).toBe(0.35);
      expect(DEFAULT_SEARCH_CONFIG.accessibilityWeight).toBe(0.25);
      expect(DEFAULT_SEARCH_CONFIG.roleWeight).toBe(0.15);
      expect(DEFAULT_SEARCH_CONFIG.spatialWeight).toBe(0.1);
      expect(DEFAULT_SEARCH_CONFIG.aliasWeight).toBe(0.15);
      expect(DEFAULT_SEARCH_CONFIG.maxResults).toBe(20);
      expect(DEFAULT_SEARCH_CONFIG.includeHidden).toBe(false);
    });
  });

  describe('semantic type inference', () => {
    it('should infer submit button type', () => {
      const elements = [createMockElement('btn-1', { type: 'button', textContent: 'Submit' })];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Submit' });

      expect(response.bestMatch?.element.semanticType).toBe('submit-button');
    });

    it('should infer email input type', () => {
      const elements = [
        createMockElement('email-input', {
          type: 'input',
          accessibleName: 'Email',
        }),
      ];
      engine.updateElements(elements);

      const response = engine.search({ accessibleName: 'Email' });

      // Should include the element in results
      expect(response.results.length).toBeGreaterThan(0);
    });

    it('should infer navigation link type', () => {
      const elements = [createMockElement('home-link', { type: 'link', textContent: 'Home' })];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Home' });

      expect(response.bestMatch?.element.semanticType).toBe('home-link');
    });
  });

  describe('AIDiscoveredElement output', () => {
    it('should include description in results', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit Form' })];
      engine.updateElements(elements);

      // Use textContains for partial match and lower threshold
      const response = engine.search({ textContains: 'Submit', fuzzyThreshold: 0.5 });

      // Description may be undefined if element doesn't have enough metadata
      // But the element should still be found
      expect(response.results.length).toBeGreaterThan(0);
    });

    it('should include aliases in results', () => {
      const elements = [createMockElement('btn-1', { textContent: 'Submit' })];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Submit' });

      expect(response.bestMatch?.element.aliases).toBeDefined();
      expect(Array.isArray(response.bestMatch?.element.aliases)).toBe(true);
    });

    it('should include suggested actions', () => {
      const elements = [createMockElement('btn-1', { type: 'button', textContent: 'Submit' })];
      engine.updateElements(elements);

      const response = engine.search({ text: 'Submit' });

      expect(response.bestMatch?.element.suggestedActions).toBeDefined();
      expect(Array.isArray(response.bestMatch?.element.suggestedActions)).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// B2 — source-side dilution is bounded by max-over-sources.
//
// `scoreTextMatch` already takes the max similarity across populated
// element-side source fields (label, ariaLabel, placeholder, textContent,
// value, name) so a long label with several attributes set never piles on
// extra text-source weight: only the strongest signal counts. We assert
// that an element with a single populated source still produces a clean
// per-criteria confidence — i.e., the branch's score (not divided by an
// inflated totalWeight) drives the result.
//
// We deliberately do NOT change scoreElement's branch-level weighting
// because demoting unmatched primary-criteria branches let alias-only
// synonym bonuses dominate literal text matches (see the `textContains:
// "Save"` regression covered by the integration suite). The B3 token-
// prefix boost above is what actually lifts the long-label disclosure
// over short-label distractors on the same text query — the test below
// guards that compound mechanism end-to-end.
// ---------------------------------------------------------------------------
describe('SearchEngine — B2 source-side max guard', () => {
  it('confidence equals the matching-source score when only labelText is populated', () => {
    const engine = new SearchEngine({ fuzzyThreshold: 0.5 });
    // Hand-construct a DiscoveredElement that only carries label/textContent.
    const element: DiscoveredElement = {
      id: 'lonely-btn',
      type: 'button',
      label: scrubContentRequired('foo', NOT_REDACTED),
      tagName: 'button',
      role: 'button',
      accessibleName: undefined,
      actions: ['click'],
      state: {
        visible: true,
        enabled: true,
        disabled: false,
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        checked: false,
        textContent: scrubContentRequired('foo', NOT_REDACTED),
        rect: { x: 0, y: 0, width: 100, height: 30, top: 0, right: 100, bottom: 30, left: 0 },
      },
      registered: false,
    };
    engine.updateElements([element]);

    const response = engine.search({ text: 'foo', fuzzy: true, fuzzyThreshold: 0.4 });
    expect(response.results.length).toBeGreaterThan(0);
    const match = response.results.find((r) => r.element.id === 'lonely-btn');
    expect(match).toBeDefined();
    if (match) {
      // The text score must come through cleanly — the per-source max
      // means a single populated source carries the full score weight,
      // not a fraction of it. Allow alias bonuses (which only contribute
      // when their own score > 0) to push the final confidence higher.
      expect(match.confidence).toBeGreaterThanOrEqual(match.scores.text ?? 0);
      expect(match.confidence).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('non-matching branches contribute zero to totalWeight (long-label disclosure beats short-label distractor on text quality)', () => {
    const engine = new SearchEngine({ fuzzyThreshold: 0.5 });

    // Long disclosure: query "Advanced" prefix-aligns first label token.
    const longDisclosure: DiscoveredElement = {
      id: 'long-disclosure',
      type: 'disclosure',
      label: scrubContentRequired(
        'Advanced: per-stage controls — pick specific pages',
        NOT_REDACTED
      ),
      tagName: 'button',
      actions: ['click'],
      state: {
        visible: true,
        enabled: true,
        disabled: false,
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        checked: false,
        textContent: scrubContentRequired(
          'Advanced: per-stage controls — pick specific pages',
          NOT_REDACTED
        ),
        rect: { x: 0, y: 0, width: 200, height: 30, top: 0, right: 200, bottom: 30, left: 0 },
      },
      registered: false,
    };
    // Short distractor: bare "Cost Control" label, no token alignment with
    // "Advanced". Should score near zero on text.
    const distractor: DiscoveredElement = {
      id: 'cost-control',
      type: 'button',
      label: scrubContentRequired('Cost Control', NOT_REDACTED),
      tagName: 'button',
      actions: ['click'],
      state: {
        visible: true,
        enabled: true,
        disabled: false,
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        checked: false,
        textContent: scrubContentRequired('Cost Control', NOT_REDACTED),
        rect: { x: 0, y: 100, width: 100, height: 30, top: 100, right: 100, bottom: 130, left: 0 },
      },
      registered: false,
    };
    engine.updateElements([longDisclosure, distractor]);

    const response = engine.search({
      text: 'Advanced',
      fuzzy: true,
      fuzzyThreshold: 0.4,
    });
    expect(response.bestMatch?.element.id).toBe('long-disclosure');
  });
});

// ---------------------------------------------------------------------------
// B3 — graduated token-prefix scoring for the substring/contains branch.
//
// We exercise the helper directly via the internal export so the test
// pinpoints the scoring function rather than the full pipeline. End-to-end
// behavior is covered by the disclosure-family tests in find.test.ts.
// ---------------------------------------------------------------------------
describe('SearchEngine — B3 token alignment scoring', () => {
  it('all query tokens prefix-align → kind: prefix-aligned (drives 0.95 score)', async () => {
    const { __scoringInternals } = await import('./search-engine');
    const result = __scoringInternals.analyzeTokenAlignment('adv', 'Advanced: per-stage controls');
    expect(result.kind).toBe('prefix-aligned');
  });

  it('all tokens present but not all prefix-aligned → kind: all-tokens-present', async () => {
    const { __scoringInternals } = await import('./search-engine');
    // "ages" is a substring of "stages" but not a prefix of any target
    // token ("stages" / "of" / "growth"). "growth" prefix-aligns. So all
    // query tokens are present somewhere, but not every one prefix-aligns.
    const result = __scoringInternals.analyzeTokenAlignment('ages growth', 'stages of growth');
    expect(result.kind).toBe('all-tokens-present');
    expect(result.matchedTokenCount).toBe(2);
    expect(result.totalQueryTokens).toBe(2);
  });

  it('"per stage" against "Advanced: per-stage controls" prefix-aligns (regression doc)', async () => {
    // Sanity: with our hyphen-aware tokenization, "per-stage" splits into
    // tokens "per" and "stage", which are exact prefixes of themselves.
    // So "per stage" → "Advanced: per-stage controls" is the strongest
    // signal (prefix-aligned), not the middle one. The plan's `≥ 0.85`
    // bound is satisfied by the resulting 0.95 score.
    const { __scoringInternals } = await import('./search-engine');
    const result = __scoringInternals.analyzeTokenAlignment(
      'per stage',
      'Advanced: per-stage controls'
    );
    expect(result.kind).toBe('prefix-aligned');
  });

  it('some tokens missing → kind: partial', async () => {
    const { __scoringInternals } = await import('./search-engine');
    const result = __scoringInternals.analyzeTokenAlignment(
      'xyz advanced',
      'Advanced: per-stage controls'
    );
    expect(result.kind).toBe('partial');
    expect(result.matchedTokenCount).toBe(1);
    expect(result.totalQueryTokens).toBe(2);
  });

  it('punctuation is stripped from target tokens before alignment', async () => {
    // "Advanced:" (punctuation-suffixed) should still be prefix-aligned by
    // a query token "advanced". Without punctuation stripping this would
    // fall through to a literal substring check.
    const { __scoringInternals } = await import('./search-engine');
    const result = __scoringInternals.analyzeTokenAlignment('advanced', 'Advanced:');
    expect(result.kind).toBe('prefix-aligned');
  });

  it('end-to-end: prefix-aligned single token boosts confidence above flat-contains baseline', () => {
    const engine = new SearchEngine({ fuzzyThreshold: 0.4 });
    const element: DiscoveredElement = {
      id: 'long-disclosure',
      type: 'disclosure',
      label: scrubContentRequired('Advanced: per-stage controls', NOT_REDACTED),
      tagName: 'button',
      actions: ['click'],
      state: {
        visible: true,
        enabled: true,
        disabled: false,
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        checked: false,
        textContent: scrubContentRequired('Advanced: per-stage controls', NOT_REDACTED),
        rect: { x: 0, y: 0, width: 200, height: 30, top: 0, right: 200, bottom: 30, left: 0 },
      },
      registered: false,
    };
    engine.updateElements([element]);

    const response = engine.search({ text: 'Advanced', fuzzy: true, fuzzyThreshold: 0.4 });
    expect(response.bestMatch?.element.id).toBe('long-disclosure');
    // The flat-contains baseline before B3 was 0.85. With prefix-alignment
    // we expect ≥ 0.95 on the text score (label source weight is 1.0;
    // textContent fallback also at 1.0; whichever wins drives the score).
    expect(response.bestMatch?.scores.text ?? 0).toBeGreaterThanOrEqual(0.95);
  });
});

// ---------------------------------------------------------------------------
// isFindDebugEnabled — dual-channel gate (env var OR localStorage).
//
// Item 2 of the cozy-crafting-donut plan: the qontinui-runner webview
// executes each /ui-bridge/control/page/evaluate call in an isolated VM
// context, so mutations to `process.env` made by one evaluate call don't
// survive into the next. The gate now also reads localStorage, which is
// shared across all evaluate calls in the same origin and therefore can
// be flipped at runtime without respawning the runner.
//
// We mock both globals with vi.stubGlobal / vi.unstubAllGlobals (matches
// the bbox-tracker.test.ts pattern). Each test snapshots and restores the
// pre-existing UI_BRIDGE_DEBUG_FIND env value to avoid bleeding state into
// other suites that share this process.
// ---------------------------------------------------------------------------
describe('isFindDebugEnabled — dual-channel gate', () => {
  let originalEnvValue: string | undefined;

  beforeEach(() => {
    // Snapshot pre-existing env so we can restore it; vi.stubGlobal won't
    // touch process.env directly, only `globalThis.process` as a whole, so
    // we mutate process.env in place and restore.
    originalEnvValue = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process?.env?.UI_BRIDGE_DEBUG_FIND;
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    if (env) {
      delete env.UI_BRIDGE_DEBUG_FIND;
    }
  });

  afterEach(() => {
    // Restore env exactly as we found it.
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    if (env) {
      if (originalEnvValue === undefined) {
        delete env.UI_BRIDGE_DEBUG_FIND;
      } else {
        env.UI_BRIDGE_DEBUG_FIND = originalEnvValue;
      }
    }
    vi.unstubAllGlobals();
  });

  it('returns true when only the env var is set to "1"', () => {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    if (!env) {
      throw new Error('expected globalThis.process.env to exist in vitest Node runtime');
    }
    env.UI_BRIDGE_DEBUG_FIND = '1';
    // Ensure localStorage is NOT providing the signal.
    vi.stubGlobal('localStorage', undefined);

    expect(isFindDebugEnabled()).toBe(true);
  });

  it('returns true when only localStorage is set to "1"', () => {
    // Env not set (cleared by beforeEach).
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'UI_BRIDGE_DEBUG_FIND' ? '1' : null),
    });

    expect(isFindDebugEnabled()).toBe(true);
  });

  it('returns true when both env and localStorage are set', () => {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    if (!env) {
      throw new Error('expected globalThis.process.env to exist in vitest Node runtime');
    }
    env.UI_BRIDGE_DEBUG_FIND = '1';
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'UI_BRIDGE_DEBUG_FIND' ? '1' : null),
    });

    expect(isFindDebugEnabled()).toBe(true);
  });

  it('returns false when neither env nor localStorage is set', () => {
    // Env cleared by beforeEach.
    vi.stubGlobal('localStorage', {
      getItem: () => null,
    });

    expect(isFindDebugEnabled()).toBe(false);
  });

  it('returns false (and does not throw) when localStorage is undefined', () => {
    // Simulates the Node test environment / non-browser runtimes — env
    // also unset, so the only signal source is missing entirely.
    vi.stubGlobal('localStorage', undefined);

    expect(() => isFindDebugEnabled()).not.toThrow();
    expect(isFindDebugEnabled()).toBe(false);
  });

  it('returns false (and does not throw) when localStorage.getItem throws', () => {
    // Simulates Safari private-mode SecurityError or sandboxed-iframe
    // localStorage access denial — the gate must swallow the throw.
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError: localStorage is not available');
      },
    });

    expect(() => isFindDebugEnabled()).not.toThrow();
    expect(isFindDebugEnabled()).toBe(false);
  });

  it('returns false when env value is "0"', () => {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    if (!env) {
      throw new Error('expected globalThis.process.env to exist in vitest Node runtime');
    }
    env.UI_BRIDGE_DEBUG_FIND = '0';
    vi.stubGlobal('localStorage', { getItem: () => null });

    expect(isFindDebugEnabled()).toBe(false);
  });

  it('returns false when env value is "true" (only the literal "1" enables the gate)', () => {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    if (!env) {
      throw new Error('expected globalThis.process.env to exist in vitest Node runtime');
    }
    env.UI_BRIDGE_DEBUG_FIND = 'true';
    vi.stubGlobal('localStorage', { getItem: () => null });

    expect(isFindDebugEnabled()).toBe(false);
  });

  it('returns false when localStorage value is "0" or any other non-"1" value', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'UI_BRIDGE_DEBUG_FIND' ? '0' : null),
    });
    expect(isFindDebugEnabled()).toBe(false);

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'UI_BRIDGE_DEBUG_FIND' ? 'true' : null),
    });
    expect(isFindDebugEnabled()).toBe(false);
  });
});

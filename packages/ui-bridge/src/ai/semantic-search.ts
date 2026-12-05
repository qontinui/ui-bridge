/**
 * The ONE semantic-search producer.
 *
 * Every transport that answers a semantic search runs this function: the
 * engine's HTTP route (`createHandlers().aiSemanticSearch`), the relay's
 * `aiSemanticSearch` command, and a host (the qontinui-runner) that imports it
 * from `@qontinui/ui-bridge/ai`. One producer, so the query, the type and role
 * filters, the §4.6 scrub and the `SemanticSearchResponse` shape cannot drift
 * between transports again (the relay used to run `SearchEngine.search`, which
 * has no `query` and answered `{results, total, timestamp}`).
 *
 * It reads the registry's elements as they are; a caller that keeps derived
 * caches fresh (the engine's `refreshElements`) does so before calling.
 */

import type {
  AIDiscoveredElement,
  SemanticSearchCriteria,
  SemanticSearchResponse,
  SemanticSearchResult,
} from './types';
import { scrubContent } from '../core/redaction';
import { answersToNamedType, semanticRole } from '../core/element-kind';
import { requestedRole, roleAttrForMatching } from '../core/aria-role';
import { registeredRowRole } from '../core/a11y';
import { isDomElement } from '../core/dom-node';
import { isGeometryRow } from '../core/geometry-element';

/** The registry surface the producer reads: its registered element rows. */
export interface SemanticSearchRegistry {
  getAllElements(): readonly unknown[];
}

/**
 * Structural read-view over a registered element row. All optional; covers the
 * fields semantic search reads off a `RegisteredElement` (which exposes
 * `.element` / `.getState()`). Glue-only; not a wire type.
 */
interface SemanticSearchElementView {
  id: string;
  type?: string;
  label?: string;
  tagName?: string;
  role?: string;
  accessibleName?: string;
  placeholder?: string;
  title?: string;
  actions?: string[];
  state?: { textContent?: string } & Record<string, unknown>;
  element?: unknown;
  getState?: () => ({ textContent?: string } & Record<string, unknown>) | undefined;
}

/**
 * Thrown for a semantic-search request with no string `query` — refused rather
 * than run, so the caller reads a typed `UB-VALIDATION-ERROR` instead of the raw
 * `TypeError` `undefined.toLowerCase()` would throw. Every transport answers it
 * with its `code`: the in-process handler from the error, and the relay before
 * anything is queued to a tab (a tab's failure crosses the relay as its message
 * alone, so a code it raised would not survive the trip). Still a `TypeError`.
 */
export class SemanticSearchRequestError extends TypeError {
  readonly code = 'UB-VALIDATION-ERROR' as const;

  constructor(detail: string) {
    super(detail);
    this.name = 'SemanticSearchRequestError';
  }
}

/** Is `err` a {@link SemanticSearchRequestError}? Checks the name, so it is bundle-safe. */
export function isSemanticSearchRequestError(err: unknown): err is SemanticSearchRequestError {
  return err instanceof Error && err.name === 'SemanticSearchRequestError';
}

/**
 * Refuse a semantic-search request that names no string `query`, with a
 * {@link SemanticSearchRequestError}. `runSemanticSearch` calls it first; the
 * relay calls it before queueing the command.
 */
export function assertSemanticSearchCriteria(
  criteria: unknown
): asserts criteria is SemanticSearchCriteria {
  const query = (criteria as { query?: unknown } | null | undefined)?.query;
  if (typeof query !== 'string') {
    throw new SemanticSearchRequestError(
      `semantic search requires a string "query" (got ${query === null ? 'null' : typeof query})`
    );
  }
}

/**
 * Run a semantic search over `registry`'s registered elements.
 *
 * A request with no string `query` throws a {@link SemanticSearchRequestError}
 * (`UB-VALIDATION-ERROR`) before the registry is read. Otherwise throws what the
 * registry read throws; the HTTP handler maps that to `AI_SEMANTIC_SEARCH_ERROR`.
 */
export function runSemanticSearch(
  registry: SemanticSearchRegistry,
  criteria: SemanticSearchCriteria
): SemanticSearchResponse {
  assertSemanticSearchCriteria(criteria);
  const startTime = performance.now();

  // Get all elements
  const allElements = registry.getAllElements() as unknown as SemanticSearchElementView[];

  // Convert to AI discovered elements for semantic search
  const aiElements: Array<{ element: AIDiscoveredElement; text: string }> = allElements.map(
    (el) => {
      // Build searchable text from element properties
      const textParts: string[] = [];

      // Prioritize description and accessible name for semantic matching
      const state = 'getState' in el && el.getState ? el.getState() : el.state;
      const textContent = state?.textContent || '';
      // §4.6 CONTENT axis: `getAllElements()` hands back the registry's
      // RAW row — the registry scrubs `label` only when it serializes —
      // so a `data-bridge-redact` element's label (and any other
      // descriptive field a row carries) is scrubbed here, before it can
      // reach `element.label` / `description` / `embeddedText` or score a
      // match. `getState()` is already scrubbed at its source.
      // `isDomElement`, not `instanceof`: an element from another realm (an
      // iframe's document) is still a live element, and a registered `<svg>`
      // is an SVGElement; a null element finds no boundary (as in
      // `materializeElements`).
      const domEl = isDomElement(el.element) ? el.element : null;
      const label = scrubContent(el.label, domEl) || '';
      const accessibleName = scrubContent(el.accessibleName, domEl) || '';
      const placeholder = scrubContent(el.placeholder, domEl) || '';
      const title = scrubContent(el.title, domEl) || '';

      if (label) textParts.push(label);
      if (accessibleName && accessibleName !== label) textParts.push(accessibleName);
      if (textContent && textContent !== label && textContent !== accessibleName) {
        textParts.push(textContent);
      }
      if (placeholder) textParts.push(`placeholder: ${placeholder}`);
      if (title) textParts.push(title);

      const combinedText = textParts.join(' ').trim() || el.id;

      // The ONE semantic-search role: `semanticRole` of the row role
      // `serializeRegisteredElement` reports (`registeredRowRole`), filtered
      // on and reported, so a reported role passed back as a query finds
      // its element again. Scope: `semanticRole`'s docstring. A geometry
      // element's role is its registered hint alone: its `element` is the
      // host canvas its whole scene shares (`core/geometry-element`).
      const role = semanticRole(
        registeredRowRole(isGeometryRow(el) ? null : domEl, el.role),
        el.type
      );

      return {
        element: {
          id: el.id,
          type: el.type,
          // The scrubbed reads above — never the raw row (§4.6).
          label: label || undefined,
          tagName: el.tagName || el.type,
          role,
          accessibleName: accessibleName || undefined,
          actions: el.actions || [],
          state: state || {},
          registered: true,
          description: label || el.id,
          aliases: [],
          suggestedActions: [],
        } as unknown as AIDiscoveredElement,
        text: combinedText,
      };
    }
  );

  // Apply type/role filters if specified
  let filteredElements = aiElements;
  if (criteria.type) {
    // A named type answers for its family (`core/element-kind`).
    filteredElements = filteredElements.filter(({ element }) =>
      answersToNamedType(element.type, criteria.type!)
    );
  }
  // The one role-query rule (`core/aria-role`): a blank role names no
  // role, and both sides are read by first recognised token, ASCII-folded.
  const wantedRole = requestedRole(criteria.role);
  if (wantedRole !== null) {
    filteredElements = filteredElements.filter(
      ({ element }) => roleAttrForMatching(element.role) === wantedRole
    );
  }

  // NOTE: Semantic search with embeddings requires server-side embedding support.
  // This producer provides the API structure. Actual embedding computation
  // should be delegated to the qontinui library or a separate embedding service.
  //
  // For now, we fall back to fuzzy text matching as a placeholder.
  // In production, this would call the qontinui embeddings module.

  const query = criteria.query.toLowerCase();
  const threshold = criteria.threshold ?? 0.5;
  const limit = criteria.limit ?? 10;

  // Simple text similarity as fallback (to be replaced with embedding similarity)
  const scoredResults: SemanticSearchResult[] = filteredElements.map(({ element, text }) => {
    // Calculate basic text similarity
    const textLower = text.toLowerCase();
    let similarity = 0;

    // Exact match
    if (textLower.includes(query)) {
      similarity = 0.9;
    } else {
      // Word overlap similarity
      const queryWords = new Set(query.split(/\s+/).filter((w: string) => w.length > 2));
      const textWords = new Set(textLower.split(/\s+/).filter((w: string) => w.length > 2));

      if (queryWords.size > 0 && textWords.size > 0) {
        let matchCount = 0;
        for (const word of queryWords) {
          for (const textWord of textWords) {
            if (textWord.includes(word) || word.includes(textWord)) {
              matchCount++;
              break;
            }
          }
        }
        similarity = (matchCount / queryWords.size) * 0.7;
      }
    }

    return {
      element,
      similarity,
      rank: 0, // Will be set after sorting
      embeddedText: text,
    };
  });

  // Filter by threshold and sort by similarity
  const filteredResults = scoredResults
    .filter((r) => r.similarity >= threshold)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);

  // Set ranks
  filteredResults.forEach((result, index) => {
    result.rank = index + 1;
  });

  return {
    results: filteredResults,
    bestMatch: filteredResults.length > 0 ? filteredResults[0] : null,
    scannedCount: filteredElements.length,
    durationMs: performance.now() - startTime,
    query: criteria.query,
    providerInfo: {
      provider: 'text-fallback',
      model: 'simple-similarity',
      dimension: 0,
    },
    timestamp: Date.now(),
  };
}

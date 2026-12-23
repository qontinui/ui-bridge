/**
 * Registry search — the AI search over a registry's registered elements
 * (`UIBridgeRegistry.searchElements`, `findByText`, `findByAccessibleName`) and
 * the alias generation it scores against.
 *
 * Moved out of `./registry` (plan `2026-12-14-game-bridge-residue-followups`
 * Phase 11b) unchanged. The registry's public methods delegate here. The
 * registry is reached through its public API only, and imported as a type, so
 * there is no runtime cycle with `./registry`.
 */

import type { RegisteredElement } from './types';
import type { UIBridgeRegistry } from './registry';
import type { SearchCriteria, SearchResult, AIDiscoveredElement } from '../ai/types';
import { readAriaLabelAttr, readTitleAttr, readPlaceholderAttr } from './a11y';
import { answersToNamedType, semanticRole } from './element-kind';
import { fuzzyMatch } from '../ai/fuzzy-matcher';
import {
  verdictOf,
  scrubContentByVerdict,
  scrubContentRequired,
  scrubAliases,
  trustDeveloperContent,
} from './redaction';
import { generateAliases, generateDescription } from '../ai/alias-generator';
import { registeredRowRole, requestedRole } from './a11y';
import { GEOMETRY_TAG_NAME, isGeometryElement } from './geometry-element';
import { isVisibilityUnmeasured } from './element-state';

/**
 * Search for elements using AI search criteria
 */
export function searchElements(
  registry: UIBridgeRegistry,
  criteria: SearchCriteria
): SearchResult[] {
  const results: SearchResult[] = [];
  const threshold = criteria.fuzzyThreshold ?? 0.7;

  for (const element of registry.getAllElements()) {
    if (!element.mounted) continue;

    const state = element.getState();

    // Skip hidden elements if not explicitly requested. One whose visibility
    // was not measured is not known to be hidden, so it stays.
    if (!criteria.fuzzy && !state.visible && !isVisibilityUnmeasured(state)) continue;

    // §4.6 — this PUBLIC projection matches AND emits DOM-derived content, so
    // gate both. CONTENT axis. `state.textContent` is already scrubbed by
    // `getElementState`; the alias/aria-label inputs are gated here so a
    // redacted element cannot be CONFIRMED by searching its secret (oracle)
    // nor have its secret EMITTED. Developer-SET `element.aliases`/`.label`
    // survive as the documented boundary.
    const redactionVerdict = verdictOf(element.element);
    // A geometry element has no node of its own (its `element` is a shared
    // host canvas), so no attribute, role or tag is read for it — only its
    // registration. The verdict above stays the host's (§4.6 boundary).
    const ownNode = isGeometryElement(element) ? null : element.element;
    // §4.6 by-construction alias gate: the GENERATED (DOM-derived) portion
    // routes through the `scrubAliases` minter (→ `[]` when content-redacted,
    // else branded), replacing the open-coded `content ? [] : generate`
    // ternary that had no compile tripwire. Developer-SET `element.aliases`
    // are the documented boundary exemption and survive.
    const aliases: string[] =
      element.aliases ?? scrubAliases(generateElementAliases(element), redactionVerdict);
    const textContent = state.textContent?.trim() || '';
    // §4.6 matching-ORACLE closure: `element.label` is DOM-scraped on
    // auto-registered elements, so scoring the raw label lets a client
    // confirm a redacted element's secret by hit-count. Skip label-matching
    // entirely when content-redacted (empty string never matches / fuzzes).
    const label = redactionVerdict.content ? '' : element.label || '';

    let maxScore = 0;
    const matchReasons: string[] = [];
    const scores: SearchResult['scores'] = {};

    // Text matching
    if (criteria.text) {
      // Exact match
      if (
        textContent.toLowerCase() === criteria.text.toLowerCase() ||
        label.toLowerCase() === criteria.text.toLowerCase()
      ) {
        maxScore = 1.0;
        matchReasons.push('exact text match');
        scores.text = 1.0;
      } else if (criteria.fuzzy !== false) {
        // Fuzzy match
        const textResult = fuzzyMatch(criteria.text, textContent, { threshold });
        const labelResult = fuzzyMatch(criteria.text, label, { threshold });
        const bestResult =
          textResult.similarity > labelResult.similarity ? textResult : labelResult;

        if (bestResult.isMatch) {
          scores.text = bestResult.similarity;
          if (bestResult.similarity > maxScore) {
            maxScore = bestResult.similarity;
            matchReasons.push(`text similarity: ${(bestResult.similarity * 100).toFixed(0)}%`);
          }
        }
      }
    }

    // Text contains
    if (criteria.textContains) {
      if (
        textContent.toLowerCase().includes(criteria.textContains.toLowerCase()) ||
        label.toLowerCase().includes(criteria.textContains.toLowerCase())
      ) {
        const containsScore = 0.85;
        scores.text = Math.max(scores.text ?? 0, containsScore);
        if (containsScore > maxScore) {
          maxScore = containsScore;
          matchReasons.push('text contains');
        }
      }
    }

    // Accessible name matching
    if (criteria.accessibleName) {
      // §4.6 oracle closure: scrub the DOM aria-label used for MATCHING so a
      // client cannot confirm the secret name by guessing it. Dev `label`
      // and already-scrubbed `textContent` are safe.
      const ariaLabel =
        scrubContentByVerdict(
          (ownNode && readAriaLabelAttr(ownNode)) || undefined,
          redactionVerdict
        ) || '';
      const accessibleName = ariaLabel || label || textContent;

      if (accessibleName.toLowerCase() === criteria.accessibleName.toLowerCase()) {
        scores.accessibility = 1.0;
        if (1.0 > maxScore) {
          maxScore = 1.0;
          matchReasons.push('accessible name match');
        }
      } else if (criteria.fuzzy !== false) {
        const result = fuzzyMatch(criteria.accessibleName, accessibleName, { threshold });
        if (result.isMatch) {
          scores.accessibility = result.similarity;
          if (result.similarity > maxScore) {
            maxScore = result.similarity;
            matchReasons.push(
              `accessible name similarity: ${(result.similarity * 100).toFixed(0)}%`
            );
          }
        }
      }
    }

    // Role matching. The role a hit reports (below) is this same value, so a
    // reported role finds its element again. Computed lazily — only when a
    // role is asked for, or when a hit is built — and at most once per row.
    let rowSemanticRoleMemo: string | undefined | null = null;
    const rowSemanticRole = (): string | undefined => {
      if (rowSemanticRoleMemo === null) {
        rowSemanticRoleMemo = semanticRole(
          // A geometry row reads its registration hint alone (`ownNode` is null).
          registeredRowRole(ownNode, element.role),
          element.type
        );
      }
      return rowSemanticRoleMemo;
    };
    const wantedRole = requestedRole(criteria.role);
    if (wantedRole !== null) {
      // The one row rule: the registered row role, read by `semanticRole`.
      if (rowSemanticRole() === wantedRole) {
        scores.role = 1.0;
        if (1.0 > maxScore) {
          maxScore = 1.0;
          matchReasons.push(`role: ${criteria.role}`);
        }
      }
    }

    // Type matching: the type a caller names answers for its whole family
    // (`input` finds a role="textbox" too; `select`, a combobox).
    if (criteria.type) {
      if (answersToNamedType(element.type, criteria.type)) {
        const typeScore = 0.9;
        scores.role = Math.max(scores.role ?? 0, typeScore);
        if (typeScore > maxScore) {
          maxScore = typeScore;
          matchReasons.push(`type: ${criteria.type}`);
        }
      }
    }

    // Alias matching
    for (const alias of aliases) {
      const searchText = criteria.text || criteria.textContains || criteria.accessibleName;
      if (searchText) {
        if (alias.toLowerCase() === searchText.toLowerCase()) {
          scores.fuzzy = 1.0;
          if (1.0 > maxScore) {
            maxScore = 1.0;
            matchReasons.push(`alias: "${alias}"`);
          }
        } else if (criteria.fuzzy !== false) {
          const result = fuzzyMatch(searchText, alias, { threshold });
          if (result.isMatch && result.similarity > (scores.fuzzy ?? 0)) {
            scores.fuzzy = result.similarity;
            if (result.similarity > maxScore) {
              maxScore = result.similarity;
              matchReasons.push(`fuzzy alias: "${alias}"`);
            }
          }
        }
      }
    }

    // Add result if above threshold
    if (maxScore >= threshold) {
      // §4.6 EMISSION gating. Per the resolved design decision, `label`
      // scrubs on the CONTENT axis regardless of dev-set-vs-scraped origin
      // (one `label` field cannot discriminate, and a dev who wraps a subtree
      // intends it hidden) — so a content-redacted element's label collapses
      // to the sentinel while a bare password field's survives. `description`
      // is derived from already-gated inputs then routed through the required
      // content scrub.
      const domAriaLabel = (ownNode && readAriaLabelAttr(ownNode)) || undefined;
      const emittedAccessibleName = domAriaLabel
        ? scrubContentByVerdict(domAriaLabel, redactionVerdict)
        : scrubContentByVerdict(element.label, redactionVerdict);
      const descriptionText =
        element.description ||
        generateDescription({
          textContent,
          ariaLabel: redactionVerdict.content ? undefined : domAriaLabel,
          elementType: element.type,
          id: element.id,
          labelText: element.label,
        });
      const aiElement: AIDiscoveredElement = {
        id: element.id,
        type: element.type,
        label: scrubContentByVerdict(element.label, redactionVerdict),
        tagName: ownNode ? ownNode.tagName.toLowerCase() : GEOMETRY_TAG_NAME,
        // The role the search matched on (`semanticRole` of the registered row role).
        role: rowSemanticRole(),
        accessibleName: emittedAccessibleName,
        actions: element.actions,
        state,
        registered: true,
        // `element.description` is developer-SET (never DOM-scraped) — the
        // documented boundary exemption, so `trustDeveloperContent` is correct.
        description: element.description
          ? (trustDeveloperContent(element.description) ??
            scrubContentRequired('', redactionVerdict))
          : scrubContentRequired(descriptionText, redactionVerdict),
        // `aliases` is EITHER dev-set (trusted) OR already gated through
        // `scrubAliases` above (→ `[]` when content-redacted). Brand each for
        // the wire slot; the generated tripwire lives in the local above.
        aliases: aliases.map((a) => trustDeveloperContent(a)),
        purpose: element.purpose,
        suggestedActions: [],
        semanticType: element.semanticType,
      };

      results.push({
        element: aiElement,
        confidence: maxScore,
        matchReasons,
        scores,
      });
    }
  }

  // Sort by confidence
  results.sort((a, b) => b.confidence - a.confidence);

  return results;
}

/**
 * Find element by visible text
 */
export function findByText(
  registry: UIBridgeRegistry,
  text: string,
  fuzzy: boolean = true
): RegisteredElement | undefined {
  const results = registry.searchElements({ text, fuzzy, fuzzyThreshold: fuzzy ? 0.7 : 1.0 });
  if (results.length > 0) {
    return registry.getElement(results[0].element.id);
  }
  return undefined;
}

/**
 * Find element by accessible name
 */
export function findByAccessibleName(
  registry: UIBridgeRegistry,
  name: string
): RegisteredElement | undefined {
  const results = registry.searchElements({ accessibleName: name, fuzzy: true });
  if (results.length > 0) {
    return registry.getElement(results[0].element.id);
  }
  return undefined;
}

/**
 * Generate aliases for an element
 */
export function generateElementAliases(element: RegisteredElement): string[] {
  const state = element.getState();
  // A geometry element's aliases come from its registration only: its
  // `element` is a host canvas shared with every other entity.
  const ownNode = isGeometryElement(element) ? null : element.element;
  return generateAliases({
    textContent: state.textContent,
    ariaLabel: ownNode ? readAriaLabelAttr(ownNode) : undefined,
    placeholder: ownNode ? readPlaceholderAttr(ownNode) : undefined,
    title: ownNode ? readTitleAttr(ownNode) : undefined,
    elementType: element.type,
    tagName: ownNode ? ownNode.tagName.toLowerCase() : GEOMETRY_TAG_NAME,
    id: element.id,
    labelText: element.label,
  });
}

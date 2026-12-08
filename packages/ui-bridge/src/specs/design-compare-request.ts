/**
 * `POST /design/compare` and `POST /design/style-fingerprint` over a live
 * page — the functions both web transports call.
 *
 * Two transports answer every `/design/*` route: the direct server handlers
 * (`server/handlers.ts`) and the browser relay (`react/commandHandlers.ts`).
 * Both call `compareRegisteredDesigns` / `fingerprintRegistered` here, so one
 * model answers whichever path a request takes — the pattern
 * `./style-inference-request.ts` set. Body validation and the comparison are
 * the pure `./design-compare-body` (which native shares); this module adds
 * only the DOM live capture, `captureCompareSnapshot`.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (D2 "Live capture", D3, D8).
 */

import { collectStructure, measuredViewport } from '../ai/design-structure';
import type { ElementDesignData } from '../core/types';
import type { QualityElementSource } from './quality-request';
import { collectSamples, measureRootFontSizePx } from './style-inference-request';
import {
  answerDesignCompare,
  answerStyleFingerprint,
  DEFAULT_LIVE_MAX_ELEMENTS,
  type DesignCompareResponse,
  type LiveCaptureReport,
  type LiveSideSpec,
  type StyleFingerprintResponse,
} from './design-compare-body';
import {
  toCompareSnapshot,
  type CompareColorScheme,
  type CompareViewportInput,
  type DesignCompareSnapshot,
} from './design-snapshot';

/** True when this host has a DOM to read (a browser or jsdom, not a bare Node server). */
function hasDom(): boolean {
  return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/** `prefers-color-scheme` now; `unknown` without `matchMedia`. */
function colorSchemeNow(): CompareColorScheme {
  try {
    if (typeof window.matchMedia !== 'function') return 'unknown';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'unknown';
  }
}

/** Options for {@link captureCompareSnapshot}; the `live` side of a compare body. */
export type CompareCaptureOptions = Partial<LiveSideSpec>;

/**
 * Capture the open page as a comparable snapshot (`ui-bridge/design-snapshot@1`).
 *
 * - Elements are read by the collector #373's style inference uses
 *   (`collectSamples`: same `scope` / `elementIds` / `maxElements`, same
 *   Typed-OM box-side correction), with each element's rect and, in
 *   registered scope, its registry label (scrubbed) and type.
 * - Over the same candidates `collectStructure` adds role, the nearest sampled
 *   ancestor (`parentId`), visibility, the paint-ancestry `backdrop` and, in
 *   document scope, the redaction-safe text of leaf elements as the label.
 * - Viewport, scroll offset and document extent come from `measuredViewport()`,
 *   so rects are in document coordinates; `colorScheme` from `matchMedia`.
 *
 * The snapshot carries labels, which feed matching only: the routes strip
 * them from anything they echo.
 */
export function captureCompareSnapshot(
  elements: readonly QualityElementSource[],
  options: CompareCaptureOptions = {}
): { snapshot: DesignCompareSnapshot; capture: LiveCaptureReport } {
  const scope = options.scope ?? 'registered';
  const { candidates, designData, capture } = collectSamples(
    elements,
    {
      scope,
      elementIds: options.elementIds,
      maxElements: options.maxElements ?? DEFAULT_LIVE_MAX_ELEMENTS,
    },
    { customProperties: false }
  );
  const dom = hasDom();
  let data: ElementDesignData[] = designData;
  if (dom && candidates.length > 0) {
    const { structure } = collectStructure(candidates);
    data = designData.map((d) => {
      const s = structure.get(d.elementId);
      return s ? { ...d, structure: s } : d;
    });
  }
  let viewport: CompareViewportInput | null = null;
  if (dom) {
    const vp = measuredViewport();
    viewport = {
      ...vp,
      devicePixelRatio: Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1,
      colorScheme: colorSchemeNow(),
    };
  }
  const rootFontSizePx = measureRootFontSizePx();
  const snapshot = toCompareSnapshot(data, {
    viewport,
    scope,
    elementCapReached: capture.elementCapReached,
    rootFontSizePx,
  });
  return {
    snapshot,
    capture: {
      scope,
      elementsAvailable: capture.elementsAvailable,
      elementsSampled: capture.elementsSampled,
      elementsSkipped: capture.elementsSkipped,
      elementCapReached: capture.elementCapReached,
      rootFontSizePx,
      notes: capture.notes,
    },
  };
}

/**
 * Answer `POST /design/compare` over the registered elements (a `live` side
 * captures them). Throws `DesignCompareInputError` on a malformed body.
 */
export function compareRegisteredDesigns(
  elements: readonly QualityElementSource[],
  request: unknown
): DesignCompareResponse {
  return answerDesignCompare(request, (live) => captureCompareSnapshot(elements, live));
}

/**
 * Answer `POST /design/style-fingerprint` over the registered elements (a
 * `live` side captures them). Throws `DesignCompareInputError` on a malformed
 * body.
 */
export function fingerprintRegistered(
  elements: readonly QualityElementSource[],
  request: unknown
): StyleFingerprintResponse {
  return answerStyleFingerprint(request, (live) => captureCompareSnapshot(elements, live));
}

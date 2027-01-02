/**
 * Quality requests over registered elements — the `/design/evaluate` family.
 *
 * Two transports answer `/design/evaluate`, `/design/evaluate/contexts`,
 * `/design/evaluate/baseline` and `/design/evaluate/diff`: the direct server
 * handlers (`server/handlers.ts`) and the browser relay
 * (`react/commandHandlers.ts`). They used to answer with two different models.
 * The relay returned a label/action coverage score with no metrics, listed
 * context names the evaluator rejects, and "diffed" a baseline by counting
 * elements, so every diff through it read as "no changes". Which transport
 * reached the page decided which model the caller got — the divergence
 * `domain_spec/ui-bridge` behaviour (7) forbids.
 *
 * Both transports call these functions, so one model answers whichever path a
 * request takes. The context list is `listContexts()` (`./quality-contexts`).
 *
 * The request body is validated here too, at the boundary both transports
 * share. The routes declare `bodyRequired`, so the caller's JSON arrives
 * as sent, and nothing else checks it. Unchecked, a string `elementIds`
 * selected elements by substring (`String.includes`), and a partial `viewport`
 * scored every viewport metric on NaN. A malformed body throws
 * `QualityRequestError`, which both transports answer with
 * `UB-VALIDATION-ERROR`. That is `domain_spec/ui-bridge` behaviour (8),
 * "degrade loudly". A field that is absent or JSON `null` is not given; a key
 * this module does not read (the adapters add `tabId`) is ignored.
 *
 * The `/design/evaluate` parse is exported on its own as `parseEvaluateRequest`
 * — pure, with no DOM access — so a transport that cannot read the live DOM
 * (the React Native server) validates with these same rules rather than a copy
 * of them, and answers the same `INVALID_REQUEST` messages.
 */

import type { ElementDesignData } from '../core/types';
import { getElementDesignData, indexCustomProperties } from '../ai/design-inspector';
import {
  disposeTokenIndex,
  noReportedTokens,
  reportedTokensOf,
  type ReportedTokens,
} from '../ai/design-tokens';
import { evaluateQuality, isMetricEnabled, qualityContextProblem } from './quality-evaluator';
import { BUILT_IN_CONTEXTS, getContext } from './quality-contexts';
import { CUSTOM_PROPERTY_METRICS } from './quality-metrics';
import { collectStructure, measuredViewport } from '../ai/design-structure';
import { collectInView, collectPaintBoxes } from '../ai/design-paint';
import { collectAutoMargins, collectRowLines } from '../ai/design-row-space';
import { isGeometryRow } from '../core/geometry-element';
import { createBaseline, diffSnapshots } from './quality-diff';
import type {
  QualityContext,
  QualityEvaluationReport,
  QualityMergedEntries,
  QualityMetricId,
  QualityPageData,
  SnapshotBaseline,
  SnapshotDiffReport,
  ViewportDimensions,
} from './quality-types';
import type { StyleGuideConfig } from './style-types';

/**
 * The fields of a registered element these requests read. A
 * `RegisteredElement` satisfies it structurally; an element whose `element` is
 * not an `HTMLElement` is skipped, because design data is read off the live DOM.
 */
export interface QualityElementSource {
  id: string;
  label?: string;
  type?: string;
  element?: unknown;
}

/** `/design/evaluate/baseline` request body. */
export interface QualityBaselineRequest {
  label?: string;
  elementIds?: string[];
}

/** `/design/evaluate/diff` request body. */
export interface QualityDiffRequest {
  elementIds?: string[];
}

/**
 * A `/design/evaluate*` request whose body does not have the route's shape, or
 * names a quality context that does not exist. Both transports answer it with
 * `UB-VALIDATION-ERROR`, never with a report computed on what the body
 * happened to hold.
 */
export class QualityRequestError extends Error {
  /** The internal code both transports map onto `UB-VALIDATION-ERROR`. */
  readonly code = 'INVALID_REQUEST';

  constructor(message: string) {
    super(message);
    this.name = 'QualityRequestError';
  }
}

/**
 * The internal failure code a `/design/evaluate*` handler answers `err` with:
 * `INVALID_REQUEST` for a malformed request, otherwise the route's own code.
 */
export function qualityFailureCode(err: unknown, routeCode: string): string {
  return err instanceof QualityRequestError ? err.code : routeCode;
}

// ============================================================================
// Request validation
// ============================================================================

type RequestBody = Record<string, unknown>;

function isObject(value: unknown): value is RequestBody {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Absent and JSON `null` both mean "not given". */
function isGiven(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function bodyOf(request: unknown, route: string): RequestBody {
  if (!isGiven(request)) return {};
  if (!isObject(request)) {
    throw new QualityRequestError(`${route}: the request body must be a JSON object`);
  }
  return request;
}

function elementIdsOf(body: RequestBody, route: string): string[] | undefined {
  const ids = body.elementIds;
  if (!isGiven(ids)) return undefined;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
    throw new QualityRequestError(`${route}: elementIds must be an array of strings`);
  }
  return ids;
}

function viewportOf(body: RequestBody, route: string): ViewportDimensions | undefined {
  const viewport = body.viewport;
  if (!isGiven(viewport)) return undefined;
  const isDimension = (v: unknown): v is number => isFiniteNumber(v) && v > 0;
  if (!isObject(viewport) || !isDimension(viewport.width) || !isDimension(viewport.height)) {
    throw new QualityRequestError(
      `${route}: viewport must be { width, height }, each a finite number greater than 0`
    );
  }
  return { width: viewport.width, height: viewport.height };
}

function stringOf(body: RequestBody, key: string, route: string): string | undefined {
  const value = body[key];
  if (!isGiven(value)) return undefined;
  if (typeof value !== 'string') {
    throw new QualityRequestError(`${route}: ${key} must be a string`);
  }
  return value;
}

function customContextOf(body: RequestBody, route: string): QualityContext | undefined {
  const context = body.customContext;
  if (!isGiven(context)) return undefined;
  // The evaluator's own shape rule, so every transport refuses the same bodies.
  const problem = qualityContextProblem(context);
  if (problem !== null) throw new QualityRequestError(`${route}: customContext${problem}`);
  return context as unknown as QualityContext;
}

/**
 * The context a `/design/evaluate` request names. Precedence: a custom context
 * object, then a context the loaded style guide declares under the requested
 * name, then the built-in of that name.
 */
function requestedContext(
  body: RequestBody,
  route: string,
  styleGuide: Pick<StyleGuideConfig, 'qualityContexts'> | null | undefined
): QualityContext {
  const custom = customContextOf(body, route);
  if (custom) return custom;
  const name = stringOf(body, 'context', route) ?? 'general';
  const declared = styleGuide?.qualityContexts;
  if (declared && Object.prototype.hasOwnProperty.call(declared, name)) {
    // A context the loaded style guide declares is request input too: refuse an
    // unusable one as a request error, before any design data is collected.
    const context: unknown = declared[name];
    const problem = qualityContextProblem(context);
    if (problem !== null) {
      throw new QualityRequestError(`${route}: quality context "${name}"${problem}`);
    }
    return context as QualityContext;
  }
  const builtIn = getContext(name);
  if (builtIn) return builtIn;
  const available = [...Object.keys(BUILT_IN_CONTEXTS), ...Object.keys(declared ?? {})];
  throw new QualityRequestError(
    `Unknown quality context: "${name}". Available: ${available.join(', ')}`
  );
}

/** A `/design/evaluate` request, validated. */
export interface ParsedEvaluateRequest {
  /** The elements to evaluate; absent means every registered element. */
  elementIds?: string[];
  /**
   * The viewport the request names. Absent when the request names none, so
   * each transport supplies its own default (the window on web, the screen on
   * React Native).
   */
  viewport?: ViewportDimensions;
  /** The context the request resolves to (see `requestedContext`). */
  context: QualityContext;
}

/**
 * Validate a `/design/evaluate` request body and resolve its quality context,
 * checking body, `elementIds`, `viewport`, `customContext` then `context`, so a
 * body wrong in two fields is refused for the first. Throws
 * `QualityRequestError` (`INVALID_REQUEST`) on a malformed body or an unknown
 * context name. Pure: it reads neither `window` nor `document`, so every
 * transport — including one with no DOM — runs this one rule set.
 */
export function parseEvaluateRequest(
  request: unknown,
  styleGuide: Pick<StyleGuideConfig, 'qualityContexts'> | null | undefined
): ParsedEvaluateRequest {
  const route = '/design/evaluate';
  const body = bodyOf(request, route);
  const elementIds = elementIdsOf(body, route);
  const viewport = viewportOf(body, route);
  const context = requestedContext(body, route, styleGuide);
  return {
    ...(elementIds !== undefined ? { elementIds } : {}),
    ...(viewport !== undefined ? { viewport } : {}),
    context,
  };
}

// ============================================================================
// The /design/evaluate family
// ============================================================================

/** What `collectDesignData` reads besides the computed styles. */
export interface DesignCollectOptions {
  /** Read custom properties (and the token index); default `true`. */
  customProperties?: boolean;
  /** Add each element's `::before` / `::after`. */
  includePseudoElements?: boolean;
  /** Attribute design properties to tokens (probes the page); default `true`. */
  attributeTokens?: boolean;
  /**
   * Read each DOM node once, whatever number of entries it has (see
   * `mergeEntries`); default `false`. Only `/design/evaluate` asks for it.
   */
  oncePerNode?: boolean;
  /**
   * Add `structure` to each element (visibility, nearest registered ancestor,
   * scroll extent, scrubbed text of text-bearing elements, functional group),
   * and read the `page` around them; default `false`. Only `/design/evaluate`
   * reads either.
   */
  structure?: boolean;
}

type LiveElement = QualityElementSource & { element: HTMLElement };

/** Types that say nothing about what an element is. */
const UNSPECIFIC_TYPES: ReadonlySet<string> = new Set(['generic', 'content-generic']);

const saysWhatItIs = (el: LiveElement): boolean =>
  el.type !== undefined && !UNSPECIFIC_TYPES.has(el.type.toLowerCase());

/** Tunable: elements listed in `mergedEntries`, at most. */
const MERGED_ENTRIES_MAX = 20;

/**
 * One entry per DOM node. The registry keeps several for one node on purpose
 * (an interactive row and a content row of one paragraph, under two ids), and
 * a metric that compares entries would compare the node with itself. The first
 * entry stands for the node, with the first type that says what it is and the
 * first label.
 */
function mergeEntries(live: readonly LiveElement[]): {
  live: LiveElement[];
  mergedEntries?: QualityMergedEntries;
} {
  const entriesOf = new Map<HTMLElement, LiveElement[]>();
  for (const el of live) {
    const entries = entriesOf.get(el.element);
    if (entries) entries.push(el);
    else entriesOf.set(el.element, [el]);
  }
  const nodes = [...entriesOf.values()];
  const doubled = nodes.filter((entries) => entries.length > 1);
  return {
    live: nodes.map((entries) => ({
      ...entries[0],
      type: (entries.find(saysWhatItIs) ?? entries[0]).type,
      label: entries.find((el) => el.label)?.label,
    })),
    ...(doubled.length > 0
      ? {
          mergedEntries: {
            count: doubled.length,
            elements: doubled.slice(0, MERGED_ENTRIES_MAX).map(([kept, ...merged]) => ({
              elementId: kept.id,
              mergedIds: merged.map((el) => el.id),
            })),
          },
        }
      : {}),
  };
}

/** What the page says beside the design data of its elements. */
function collectPage(
  { textBlocks, textBlocksTruncated }: ReturnType<typeof collectStructure>,
  elements: readonly ElementDesignData[],
  live: readonly LiveElement[],
  isWholePage: boolean
): QualityPageData {
  const elementOf = new Map(live.map((el) => [el.id, el.element]));
  return {
    textBlocks,
    textBlocksTruncated,
    rowLines: collectRowLines(elements, elementOf),
    ...collectAutoMargins(elements, elementOf),
    // A request that names elements asks about them, not about the page around them.
    ...(isWholePage
      ? collectPaintBoxes(elements, elementOf)
      : { inView: collectInView(elements, elementOf) }),
  };
}

/**
 * Read live design data for the selected elements (all of them when
 * `elementIds` is absent).
 *
 * Custom properties are read rule-first, once for the whole batch
 * (`indexCustomProperties`). Pass `customProperties: false` when nothing
 * downstream reads them, and the stylesheets are not walked at all.
 * `includePseudoElements` adds each element's `::before` / `::after`.
 */
export function collectDesignData(
  elements: readonly QualityElementSource[],
  elementIds?: readonly string[],
  options: DesignCollectOptions = {}
): ElementDesignData[] {
  return collectDesignBatch(elements, elementIds, options).elements;
}

/**
 * `collectDesignData`, plus the page's root design tokens, reported once for
 * the batch rather than per element (`ai/design-tokens.ts`). The tokens are
 * empty when custom properties are not read, or there is no document.
 */
export function collectDesignBatch(
  elements: readonly QualityElementSource[],
  elementIds?: readonly string[],
  options: DesignCollectOptions = {}
): {
  elements: ElementDesignData[];
  page?: QualityPageData;
  mergedEntries?: QualityMergedEntries;
} & ReportedTokens {
  const wanted = elementIds ? new Set(elementIds) : null;
  const selected: LiveElement[] = [];
  for (const el of elements) {
    // A geometry-backed element's `element` is the host canvas its whole
    // scene shares (`core/geometry-element`): it has no node of its own, so
    // it is not measured as one more copy of the canvas.
    if (
      (wanted === null || wanted.has(el.id)) &&
      el.element instanceof HTMLElement &&
      !isGeometryRow(el)
    ) {
      selected.push(el as LiveElement);
    }
  }
  const { live, mergedEntries } = options.oncePerNode
    ? mergeEntries(selected)
    : { live: selected, mergedEntries: undefined };
  const customProperties =
    options.customProperties === false || typeof document === 'undefined'
      ? false
      : indexCustomProperties(
          document,
          live.map((el) => el.element)
        );
  try {
    const structure = options.structure ? collectStructure(live) : null;
    const designData = live.map((el) => {
      const data = getElementDesignData(el.element, {
        elementId: el.id,
        label: el.label,
        type: el.type,
        customProperties,
        includePseudoElements: options.includePseudoElements,
        attributeTokens: options.attributeTokens,
      });
      const s = structure?.structure.get(el.id);
      return s ? { ...data, structure: s } : data;
    });
    const page = structure && collectPage(structure, designData, live, wanted === null);
    return {
      elements: designData,
      ...(page ? { page } : {}),
      ...(mergedEntries ? { mergedEntries } : {}),
      // After the elements: the scopes they sit in are registered as they are read.
      ...(customProperties ? reportedTokensOf(customProperties.tokens) : noReportedTokens()),
    };
  } finally {
    if (customProperties) disposeTokenIndex(customProperties.tokens);
  }
}

function windowViewport(): ViewportDimensions {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** The metrics that read `ElementDesignData.structure` or `QualityPageData`. */
const STRUCTURE_METRICS: readonly QualityMetricId[] = [
  'elementDensity',
  'headingHierarchy',
  'whitespaceRatio',
  'contentOverflow',
  'informationDensity',
  'containerEfficiency',
  'viewportUtilization',
  'localDensityBalance',
  'horizontalBalance',
  'verticalBalance',
  'spacingConsistency',
  'spacingScaleAdherence',
  'wcagContrastCompliance',
  'colorHarmony',
  'saturationConsistency',
];

/**
 * Answer `/design/evaluate`: the 28 metrics as values, under the requested
 * context (see `requestedContext`), parsed by `parseEvaluateRequest`. Throws
 * `QualityRequestError` on a malformed body or an unknown context name. The stylesheets are walked for
 * custom properties only when the context enables a metric that reads them.
 */
export function evaluateRegisteredQuality(
  elements: readonly QualityElementSource[],
  request: unknown,
  styleGuide: Pick<StyleGuideConfig, 'qualityContexts'> | null | undefined
): QualityEvaluationReport {
  const { elementIds, viewport, context } = parseEvaluateRequest(request, styleGuide);
  const batch = collectDesignBatch(elements, elementIds, {
    customProperties: CUSTOM_PROPERTY_METRICS.some((id) => isMetricEnabled(context, id)),
    structure: STRUCTURE_METRICS.some((id) => isMetricEnabled(context, id)),
    oncePerNode: true,
  });
  // A caller-supplied viewport is a hypothetical one: the document's measured
  // extent belongs to the window's, so it is attached only then.
  const report = evaluateQuality(
    batch.elements,
    viewport ?? measuredViewport(),
    context,
    batch.page
  );
  return batch.mergedEntries ? { ...report, mergedEntries: batch.mergedEntries } : report;
}

/**
 * Answer `/design/evaluate/baseline`: capture the baseline the diff reads.
 * Throws `QualityRequestError` on a malformed body.
 */
export function captureQualityBaseline(
  elements: readonly QualityElementSource[],
  request: unknown
): SnapshotBaseline {
  const route = '/design/evaluate/baseline';
  const body = bodyOf(request, route);
  const elementIds = elementIdsOf(body, route);
  const label = stringOf(body, 'label', route);
  return createBaseline(collectDesignData(elements, elementIds), windowViewport(), label);
}

/**
 * Answer `/design/evaluate/diff`: style and layout changes since the baseline.
 * Throws `QualityRequestError` on a malformed body.
 */
export function diffQualityBaseline(
  baseline: SnapshotBaseline,
  elements: readonly QualityElementSource[],
  request: unknown
): SnapshotDiffReport {
  const route = '/design/evaluate/diff';
  const elementIds = elementIdsOf(bodyOf(request, route), route);
  return diffSnapshots(baseline, collectDesignData(elements, elementIds));
}

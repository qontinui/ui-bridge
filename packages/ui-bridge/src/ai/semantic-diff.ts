/**
 * Semantic Diff
 *
 * Tracks and describes semantic changes between snapshots
 * with LLM-friendly summaries and suggested actions.
 */

import type {
  SemanticSnapshot,
  SemanticDiff,
  SemanticContribution,
  ContributionChange,
  ElementChange,
  ElementModification,
  AIDiscoveredElement,
  ContentChanges,
  TextChange,
  MetricChange,
  StatusChange,
} from './types';
import { generateDiffSummary } from './summary-generator';
import { truncateCodePoints } from '../core/text';
import { isVisibilityUnmeasured } from '../core/element-state';

/**
 * Configuration for semantic diff
 */
export interface SemanticDiffConfig {
  /** Ignore insignificant changes */
  ignoreInsignificant: boolean;
  /** Properties to track for modifications */
  trackedProperties: string[];
  /** Generate suggested actions */
  generateSuggestions: boolean;
  /**
   * Maximum entries to report in each of `changes.appeared`,
   * `changes.disappeared` and `changes.modified`, and the most appeared or
   * disappeared elements the summary names. A DISPLAY limit only: the result
   * still carries `appearedTotal` / `appearedTruncated`, `disappearedTotal` /
   * `disappearedTruncated` and `modifiedTotal` / `modifiedTruncated`; the
   * probable trigger, the suggested actions and the content changes are
   * derived from the full lists; and any check that
   * must see every change (effect containment, concurrent attribution, the
   * change tracker's predicates) passes `Infinity`. With `Infinity` the
   * summary is left empty (`''`): such a diff is matched, not answered, and
   * `capDiff` writes the summary of the diff that is answered.
   */
  maxModifications: number;
}

/**
 * Default diff configuration
 */
export const DEFAULT_DIFF_CONFIG: SemanticDiffConfig = {
  ignoreInsignificant: true,
  trackedProperties: ['visible', 'enabled', 'focused', 'checked', 'value', 'textContent'],
  generateSuggestions: true,
  maxModifications: 20,
};

/**
 * Properties that are considered insignificant
 */
const INSIGNIFICANT_PROPERTIES = new Set(['rect', 'computedStyles', 'innerHTML']);

/**
 * Compute semantic diff between two snapshots
 */
export function computeDiff(
  fromSnapshot: SemanticSnapshot,
  toSnapshot: SemanticSnapshot,
  config: Partial<SemanticDiffConfig> = {}
): SemanticDiff {
  const startTime = performance.now();
  const finalConfig = { ...DEFAULT_DIFF_CONFIG, ...config };

  // Build element maps for comparison
  const fromElements = new Map(fromSnapshot.elements.map((el) => [el.id, el]));
  const toElements = new Map(toSnapshot.elements.map((el) => [el.id, el]));

  // Find appeared elements
  const appeared: ElementChange[] = [];
  for (const [id, element] of toElements) {
    if (!fromElements.has(id)) {
      appeared.push({
        elementId: id,
        description: element.description,
        type: element.type,
        semanticType: element.semanticType,
      });
    }
  }

  // Find disappeared elements
  const disappeared: ElementChange[] = [];
  for (const [id, element] of fromElements) {
    if (!toElements.has(id)) {
      disappeared.push({
        elementId: id,
        description: element.description,
        type: element.type,
        semanticType: element.semanticType,
      });
    }
  }

  // Find modified elements
  const modified: ElementModification[] = [];
  for (const [id, toElement] of toElements) {
    const fromElement = fromElements.get(id);
    if (fromElement) {
      const modifications = compareElements(fromElement, toElement, finalConfig);
      modified.push(...modifications);
    }
  }

  // The probable trigger, the suggested actions and the content changes read
  // the full lists; only the answer below is capped.
  const probableTrigger = detectTrigger(appeared, disappeared, modified);

  // Generate suggested actions
  const suggestedActions = finalConfig.generateSuggestions
    ? generateSuggestedActionsFromDiff(appeared, disappeared, modified, probableTrigger)
    : undefined;

  // Detect page changes
  const pageChanges = detectPageChanges(fromSnapshot, toSnapshot);

  // Detect content changes
  const contentChanges = detectContentChanges(fromElements, toElements);

  // Semantic contributions whose digest changed (plan 2026-12-06 Phase 5).
  const contributionChanges = diffContributions(
    fromSnapshot.contributions,
    toSnapshot.contributions
  );

  // The display cap, applied last by `capDiff`, which also writes the summary
  // and the six totals.
  return cutDiff(
    {
      summary: '',
      fromSnapshotId: fromSnapshot.snapshotId,
      toSnapshotId: toSnapshot.snapshotId,
      changes: { appeared, disappeared, modified },
      modifiedTotal: modified.length,
      modifiedTruncated: false,
      appearedTotal: appeared.length,
      appearedTruncated: false,
      disappearedTotal: disappeared.length,
      disappearedTruncated: false,
      contentChanges: contentChanges || undefined,
      probableTrigger,
      suggestedActions,
      pageChanges,
      ...(contributionChanges.length > 0 ? { contributionChanges } : {}),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
    },
    finalConfig.maxModifications,
    // An uncapped diff is matched or categorized, never answered as it is: its
    // summary is written by the `capDiff` that answers it, so building one
    // here would be thrown away.
    finalConfig.maxModifications !== Infinity
  );
}

/**
 * `diff` as a door answers it: each of `changes.appeared`, `changes.disappeared`
 * and `changes.modified` cut to its first `maxModifications` entries (a
 * negative cap reads as 0, `NaN` as the default 20), the six totals and
 * truncation flags set (a total `diff` already carries is kept, so capping an
 * already-capped diff still counts every change), and the summary written to
 * name at most that many appeared and disappeared elements and count the rest.
 * Everything else is `diff`'s own. Pass `Infinity` for the full lists.
 *
 * `computeDiff` ends with it, and a caller that computed a diff uncapped to
 * match or categorize against every change (`ChangeTracker`) caps the diff it
 * answers with it. `computeDiff` with `maxModifications: Infinity` leaves the
 * summary empty, so `capDiff(diff, Infinity)` is how to answer such a diff
 * whole, summary included.
 */
export function capDiff(diff: SemanticDiff, maxModifications: number): SemanticDiff {
  return cutDiff(diff, maxModifications, true);
}

/** {@link capDiff}, writing the summary only when `writeSummary` (else `''`). */
function cutDiff(
  diff: SemanticDiff,
  maxModifications: number,
  writeSummary: boolean
): SemanticDiff {
  const max = Number.isNaN(maxModifications)
    ? DEFAULT_DIFF_CONFIG.maxModifications
    : Math.max(0, maxModifications);
  const { appeared, disappeared, modified } = diff.changes;
  const appearedTotal = diff.appearedTotal ?? appeared.length;
  const disappearedTotal = diff.disappearedTotal ?? disappeared.length;
  const modifiedTotal = diff.modifiedTotal ?? modified.length;
  const shown = {
    appeared: appeared.slice(0, max),
    disappeared: disappeared.slice(0, max),
    modified: modified.slice(0, max),
  };

  return {
    ...diff,
    summary: writeSummary
      ? diffSummary(diff, shown.modified, max, appearedTotal, disappearedTotal, modifiedTotal)
      : '',
    changes: shown,
    modifiedTotal,
    modifiedTruncated: shown.modified.length < modifiedTotal,
    appearedTotal,
    appearedTruncated: shown.appeared.length < appearedTotal,
    disappearedTotal,
    disappearedTruncated: shown.disappeared.length < disappearedTotal,
  };
}

/** The summary {@link capDiff} writes for `diff` cut to `max`. */
function diffSummary(
  diff: SemanticDiff,
  shownModified: ElementModification[],
  max: number,
  appearedTotal: number,
  disappearedTotal: number,
  modifiedTotal: number
): string {
  const { appeared, disappeared } = diff.changes;
  let summary = generateDiffSummary(
    appeared.map((e) => e.description),
    disappeared.map((e) => e.description),
    shownModified,
    max,
    { appeared: appearedTotal, disappeared: disappearedTotal, modified: modifiedTotal }
  );
  const contributionChanges = diff.contributionChanges ?? [];
  if (contributionChanges.length > 0) {
    const lines = contributionChanges.map(
      (c) =>
        `  - ${c.name}: ${c.after ? c.after.summary : 'gone'}` +
        (c.changedFacts.length > 0 ? ` (changed: ${c.changedFacts.join(', ')})` : '')
    );
    const block = ['Contributions changed:', ...lines].join('\n');
    summary = summary === 'No changes detected' ? block : `${summary}\n${block}`;
  }
  return summary;
}

/**
 * The contributions whose digest differs between two snapshots, including one
 * present on one side only, in name order. Equal digests are no change,
 * whatever the facts or summary say: the digest is the contributor's own
 * statement of what is meaningful. A side is read by its own keys only, so a
 * contributor named like an `Object.prototype` member (`constructor`,
 * `__proto__`) is `null` on the side where it is absent.
 *
 * A change carries copies of the two contributions ({@link copyContribution}),
 * never the snapshots' own: the `to` snapshot of an `/ai/diff` is the one its
 * door just recorded as the next baseline, so a caller in the same process
 * that edited the answer would otherwise rewrite the door's history.
 */
export function diffContributions(
  from: Record<string, SemanticContribution> | undefined,
  to: Record<string, SemanticContribution> | undefined
): ContributionChange[] {
  const names = [...new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})])].sort();
  const changes: ContributionChange[] = [];
  for (const name of names) {
    const before = ownContribution(from, name);
    const after = ownContribution(to, name);
    if (before && after && before.digest === after.digest) continue;
    const keys = [
      ...new Set([...Object.keys(before?.facts ?? {}), ...Object.keys(after?.facts ?? {})]),
    ].sort();
    const changedFacts = keys.filter((k) => {
      const inBefore = before !== null && Object.prototype.hasOwnProperty.call(before.facts, k);
      const inAfter = after !== null && Object.prototype.hasOwnProperty.call(after.facts, k);
      return inBefore !== inAfter || !Object.is(before?.facts[k], after?.facts[k]);
    });
    changes.push({
      name,
      before: before ? copyContribution(before) : null,
      after: after ? copyContribution(after) : null,
      changedFacts,
    });
  }
  return changes;
}

/**
 * A copy of `contribution` that shares no object with it. Facts are scalar,
 * so a copy of the contribution and of its `facts` is copy enough. The spread
 * defines each fact as an own data property, so a `__proto__` fact stays a
 * fact of the copy.
 */
export function copyContribution(contribution: SemanticContribution): SemanticContribution {
  return { ...contribution, facts: { ...contribution.facts } };
}

/**
 * A copy of a snapshot's `contributions` record that shares no object with
 * it: each contribution copied by {@link copyContribution}. `Object.fromEntries`
 * defines each name as an own data property, so a contributor registered as
 * `__proto__` keeps its own name.
 */
export function copyContributions(
  contributions: Record<string, SemanticContribution> | undefined
): Record<string, SemanticContribution> | undefined {
  if (!contributions) return undefined;
  return Object.fromEntries(
    Object.entries(contributions).map(([name, contribution]) => [
      name,
      copyContribution(contribution),
    ])
  );
}

/**
 * The contribution `record` holds under `name` as its own key, or `null`.
 * `record[name]` alone would answer an inherited member for a name such as
 * `constructor`, and the record's prototype for `__proto__`. A `null` record
 * holds nothing, as `diffContributions` reads it when it gathers names: a
 * snapshot another serializer wrote may carry `contributions: null`.
 */
function ownContribution(
  record: Record<string, SemanticContribution> | null | undefined,
  name: string
): SemanticContribution | null {
  if (record == null || !Object.prototype.hasOwnProperty.call(record, name)) return null;
  return record[name] ?? null;
}

/**
 * Compare two elements and return modifications
 */
function compareElements(
  fromElement: AIDiscoveredElement,
  toElement: AIDiscoveredElement,
  config: SemanticDiffConfig
): ElementModification[] {
  const modifications: ElementModification[] = [];

  for (const property of config.trackedProperties) {
    const fromValue = getPropertyValue(fromElement, property);
    const toValue = getPropertyValue(toElement, property);

    if (fromValue !== toValue) {
      // Check significance
      const isSignificant = isSignificantChange(property, fromValue, toValue);

      if (!config.ignoreInsignificant || isSignificant) {
        modifications.push({
          elementId: toElement.id,
          description: toElement.description,
          property,
          from: formatValue(fromValue),
          to: formatValue(toValue),
          significant: isSignificant,
          ...(property === 'visible' && unmeasuredSideOf(fromElement, toElement)),
        });
      }
    }
  }

  return modifications;
}

/** The `unmeasured` marker of a `visible` change: which side was not measured, if any. */
export function unmeasuredSideOf(
  fromElement: AIDiscoveredElement,
  toElement: AIDiscoveredElement
): Pick<ElementModification, 'unmeasured'> {
  const pre = isVisibilityUnmeasured(fromElement.state);
  const post = isVisibilityUnmeasured(toElement.state);
  if (pre && post) return { unmeasured: 'both' };
  if (pre) return { unmeasured: 'pre' };
  return post ? { unmeasured: 'post' } : {};
}

/**
 * Get a property value from an element
 */
function getPropertyValue(element: AIDiscoveredElement, property: string): unknown {
  if (property in element.state) {
    return element.state[property as keyof typeof element.state];
  }
  return element[property as keyof AIDiscoveredElement];
}

/**
 * Check if a change is significant
 */
function isSignificantChange(property: string, fromValue: unknown, toValue: unknown): boolean {
  // Insignificant properties
  if (INSIGNIFICANT_PROPERTIES.has(property)) {
    return false;
  }

  // Visibility changes are always significant
  if (property === 'visible') {
    return true;
  }

  // Enabled state changes are significant
  if (property === 'enabled') {
    return true;
  }

  // Focus changes are significant
  if (property === 'focused') {
    return true;
  }

  // Checked state changes are significant
  if (property === 'checked') {
    return true;
  }

  // Value changes are significant if non-empty
  if (property === 'value') {
    return Boolean(fromValue) || Boolean(toValue);
  }

  // Text content changes are significant if substantial
  if (property === 'textContent') {
    const fromText = String(fromValue || '');
    const toText = String(toValue || '');
    // Significant if more than whitespace changes
    return fromText.trim() !== toText.trim();
  }

  return true;
}

/**
 * Format a value for display
 */
function formatValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') {
    // Truncate long strings
    if (value.length > 50) {
      return truncateCodePoints(value, 47) + '...';
    }
    return value;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      // Circular references (e.g. DOM elements with React Fiber nodes)
      return '[object]';
    }
  }
  return String(value);
}

/**
 * Detect the probable trigger for the changes
 */
function detectTrigger(
  appeared: ElementChange[],
  disappeared: ElementChange[],
  modified: ElementModification[]
): string | undefined {
  // Check for form validation
  const hasNewErrors = appeared.some(
    (e) => e.description.toLowerCase().includes('error') || e.type === 'error'
  );
  if (hasNewErrors) {
    return 'Form validation';
  }

  // Check for modal appearance
  const hasNewModal = appeared.some(
    (e) => e.type === 'dialog' || e.semanticType?.includes('dialog')
  );
  if (hasNewModal) {
    return 'Modal opened';
  }

  // Check for modal dismissal
  const hasModalDismissed = disappeared.some(
    (e) => e.type === 'dialog' || e.semanticType?.includes('dialog')
  );
  if (hasModalDismissed) {
    return 'Modal closed';
  }

  // Check for loading state
  const hasLoading = modified.some((m) => m.description.toLowerCase().includes('loading'));
  if (hasLoading) {
    return 'Loading state change';
  }

  // Check for focus change
  const hasFocusChange = modified.some((m) => m.property === 'focused');
  if (hasFocusChange && modified.length <= 2) {
    return 'Focus changed';
  }

  // Check for value change (user input)
  const hasValueChange = modified.some((m) => m.property === 'value');
  if (hasValueChange && modified.length <= 2) {
    return 'User input';
  }

  // Check for visibility changes (dropdown, accordion). One with an unmeasured
  // side may not have happened, so it is no evidence of a trigger.
  const visibilityChanges = modified.filter(
    (m) => m.property === 'visible' && m.unmeasured === undefined
  );
  if (visibilityChanges.length > 0 && visibilityChanges.length <= 5) {
    return 'UI expansion/collapse';
  }

  // Multiple elements appeared (navigation)
  if (appeared.length > 5) {
    return 'Page navigation';
  }

  return undefined;
}

/**
 * Detect page-level changes
 */
function detectPageChanges(
  fromSnapshot: SemanticSnapshot,
  toSnapshot: SemanticSnapshot
): SemanticDiff['pageChanges'] | undefined {
  const urlChanged = fromSnapshot.page.url !== toSnapshot.page.url;
  const titleChanged = fromSnapshot.page.title !== toSnapshot.page.title;

  if (!urlChanged && !titleChanged) {
    return undefined;
  }

  return {
    urlChanged,
    titleChanged,
    newUrl: urlChanged ? toSnapshot.page.url : undefined,
    newTitle: titleChanged ? toSnapshot.page.title : undefined,
  };
}

/**
 * Generate suggested actions based on the diff
 */
function generateSuggestedActionsFromDiff(
  appeared: ElementChange[],
  disappeared: ElementChange[],
  modified: ElementModification[],
  trigger?: string
): string[] {
  const suggestions: string[] = [];

  // Suggestions based on trigger
  if (trigger === 'Form validation') {
    suggestions.push('Fix the validation errors before submitting');
  }

  if (trigger === 'Modal opened') {
    const modal = appeared.find((e) => e.type === 'dialog' || e.semanticType?.includes('dialog'));
    if (modal) {
      suggestions.push(`Interact with the "${modal.description}" dialog`);
    }
  }

  if (trigger === 'Modal closed') {
    suggestions.push('Continue with the main page interaction');
  }

  // Suggestions based on appeared elements
  for (const element of appeared.slice(0, 3)) {
    if (element.type === 'button' && element.semanticType === 'submit-button') {
      suggestions.push(`Click the "${element.description}" to proceed`);
    }
    if (element.description.toLowerCase().includes('error')) {
      suggestions.push(`Address the error: ${element.description}`);
    }
  }

  // Suggestions based on modifications
  for (const mod of modified.slice(0, 3)) {
    if (mod.property === 'enabled' && mod.to === 'true') {
      suggestions.push(`"${mod.description}" is now enabled`);
    }
    if (mod.property === 'visible' && mod.to === 'true') {
      suggestions.push(`"${mod.description}" is now visible`);
    }
  }

  return suggestions.slice(0, 5);
}

/**
 * Create a diff manager for tracking changes over time
 */
export class SemanticDiffManager {
  private config: SemanticDiffConfig;
  private lastSnapshot: SemanticSnapshot | null = null;

  constructor(config: Partial<SemanticDiffConfig> = {}) {
    this.config = { ...DEFAULT_DIFF_CONFIG, ...config };
  }

  /**
   * Update with new snapshot and get diff
   */
  update(newSnapshot: SemanticSnapshot): SemanticDiff | null {
    if (!this.lastSnapshot) {
      this.lastSnapshot = newSnapshot;
      return null;
    }

    const diff = computeDiff(this.lastSnapshot, newSnapshot, this.config);
    this.lastSnapshot = newSnapshot;
    return diff;
  }

  /**
   * Get diff from a specific snapshot to current
   */
  diffFrom(fromSnapshot: SemanticSnapshot): SemanticDiff | null {
    if (!this.lastSnapshot) return null;
    return computeDiff(fromSnapshot, this.lastSnapshot, this.config);
  }

  /**
   * Reset the manager
   */
  reset(): void {
    this.lastSnapshot = null;
  }

  /**
   * Get the last known snapshot
   */
  getLastSnapshot(): SemanticSnapshot | null {
    return this.lastSnapshot;
  }
}

/**
 * Create a semantic diff manager
 */
export function createDiffManager(config?: Partial<SemanticDiffConfig>): SemanticDiffManager {
  return new SemanticDiffManager(config);
}

/**
 * How many elements appeared in `diff`: its `appearedTotal`, or the list's
 * length for a diff that carries no total (one another serializer wrote).
 */
export function appearedCount(diff: SemanticDiff): number {
  return diff.appearedTotal ?? diff.changes.appeared.length;
}

/** How many elements disappeared in `diff`, read as {@link appearedCount} reads it. */
export function disappearedCount(diff: SemanticDiff): number {
  return diff.disappearedTotal ?? diff.changes.disappeared.length;
}

/**
 * Utility: Check if any significant changes occurred.
 *
 * A semantic contribution change counts unless `options.contributions` is
 * `false`. The settle and attribution loops (`ChangeTracker`,
 * `BackgroundObserver`) pass `false`: a contributor such as a running 3D scene
 * changes its digest on every tick by design, and counting that would keep an
 * action from ever settling. `GET /ai/diff` counts it.
 */
export function hasSignificantChanges(
  diff: SemanticDiff,
  options: { contributions?: boolean } = {}
): boolean {
  if (appearedCount(diff) > 0) return true;
  if (disappearedCount(diff) > 0) return true;
  if (diff.changes.modified.some((m) => m.significant)) return true;
  if (diff.pageChanges?.urlChanged) return true;
  if (options.contributions !== false && (diff.contributionChanges?.length ?? 0) > 0) {
    return true;
  }
  if (diff.contentChanges) {
    const cc = diff.contentChanges;
    if (cc.textChanges.length > 0) return true;
    if (cc.metricChanges.some((m) => m.significant)) return true;
    if (cc.statusChanges.length > 0) return true;
  }
  return false;
}

/**
 * Utility: Get a brief description of what changed
 */
export function describeDiff(diff: SemanticDiff): string {
  const parts: string[] = [];

  const appearedTotal = appearedCount(diff);
  if (appearedTotal > 0) {
    parts.push(`${appearedTotal} elements appeared`);
  }

  const disappearedTotal = disappearedCount(diff);
  if (disappearedTotal > 0) {
    parts.push(`${disappearedTotal} elements disappeared`);
  }

  const significantMods = diff.changes.modified.filter((m) => m.significant);
  if (significantMods.length > 0) {
    const doubtful = significantMods.filter((m) => m.unmeasured !== undefined).length;
    const note = doubtful > 0 ? ` (${doubtful} with visibility unmeasured)` : '';
    parts.push(`${significantMods.length} elements modified${note}`);
  }

  if (diff.pageChanges?.urlChanged) {
    parts.push('URL changed');
  }

  if (diff.contentChanges) {
    parts.push(diff.contentChanges.summary);
  }

  if (diff.contributionChanges && diff.contributionChanges.length > 0) {
    parts.push(`${diff.contributionChanges.map((c) => c.name).join(', ')} changed`);
  }

  if (parts.length === 0) {
    return 'No significant changes';
  }

  return parts.join(', ');
}

// ============================================================================
// Content Change Detection
// ============================================================================

/**
 * Content types that represent metric values
 */
const METRIC_CONTENT_TYPES = new Set(['metric-value']);

/**
 * Content types that represent status indicators
 */
const STATUS_CONTENT_TYPES = new Set(['status-message', 'badge']);

/**
 * Content types that represent headings
 */
const HEADING_CONTENT_TYPES = new Set(['heading']);

/**
 * Check if an element is a content element based on its category or contentMetadata
 */
function isContentElement(element: AIDiscoveredElement): boolean {
  return element.category === 'content' || element.contentMetadata !== undefined;
}

/**
 * Get the content type from an element's metadata or type field
 */
function getContentType(element: AIDiscoveredElement): string {
  if (element.contentMetadata?.contentRole) {
    return element.contentMetadata.contentRole;
  }
  // Fall back to element type for content elements
  return element.type;
}

/**
 * Detect content-specific changes between two snapshots
 */
function detectContentChanges(
  fromElements: Map<string, AIDiscoveredElement>,
  toElements: Map<string, AIDiscoveredElement>
): ContentChanges | null {
  const textChanges: TextChange[] = [];
  const metricChanges: MetricChange[] = [];
  const statusChanges: StatusChange[] = [];

  // Check content elements that exist in both snapshots (modified)
  for (const [id, toElement] of toElements) {
    const fromElement = fromElements.get(id);

    if (fromElement) {
      // Both exist - check for text content changes on content elements
      if (isContentElement(toElement) || isContentElement(fromElement)) {
        const fromText = (fromElement.state.textContent || '').trim();
        const toText = (toElement.state.textContent || '').trim();

        if (fromText !== toText) {
          const contentType = getContentType(toElement);
          const label = toElement.description || toElement.accessibleName || id;

          // Classify by content type
          if (METRIC_CONTENT_TYPES.has(contentType) || contentType === 'metric') {
            const parsed = parseMetricChange(fromText, toText, id, label);
            if (parsed) {
              metricChanges.push(parsed);
            }
          } else if (STATUS_CONTENT_TYPES.has(contentType) || contentType === 'status') {
            statusChanges.push({
              elementId: id,
              label,
              oldStatus: fromText,
              newStatus: toText,
              direction: classifyStatusDirection(fromText, toText),
            });
          } else {
            textChanges.push({
              elementId: id,
              contentType,
              oldText: fromText,
              newText: toText,
              changeType: 'modified',
            });
          }
        }
      }
    } else {
      // New content element appeared
      if (isContentElement(toElement)) {
        const toText = (toElement.state.textContent || '').trim();
        if (toText) {
          textChanges.push({
            elementId: id,
            contentType: getContentType(toElement),
            oldText: '',
            newText: toText,
            changeType: 'added',
          });
        }
      }
    }
  }

  // Check for content elements that disappeared
  for (const [id, fromElement] of fromElements) {
    if (!toElements.has(id) && isContentElement(fromElement)) {
      const fromText = (fromElement.state.textContent || '').trim();
      if (fromText) {
        textChanges.push({
          elementId: id,
          contentType: getContentType(fromElement),
          oldText: fromText,
          newText: '',
          changeType: 'removed',
        });
      }
    }
  }

  // If no content changes detected, return null
  if (textChanges.length === 0 && metricChanges.length === 0 && statusChanges.length === 0) {
    return null;
  }

  return {
    textChanges,
    metricChanges,
    statusChanges,
    summary: generateContentChangeSummary(textChanges, metricChanges, statusChanges),
  };
}

// ============================================================================
// Metric Value Parsing
// ============================================================================

/**
 * Parse a numeric value from a string, handling common formats:
 * - Plain numbers: "42", "1,234", "1234.56"
 * - Percentages: "95%", "12.5%"
 * - Currency: "$1,234", "$1,234.56", "-$50"
 * - Duration: "2h 30m", "1.5s", "100ms"
 * - Negative values: "-42", "($500)"
 *
 * Returns the numeric value or null if not parseable.
 */
export function parseNumericValue(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Handle parenthesized negatives: ($500) -> -500
  let working = trimmed;
  let negate = false;
  if (working.startsWith('(') && working.endsWith(')')) {
    working = working.slice(1, -1).trim();
    negate = true;
  }

  // Strip leading negative sign
  if (working.startsWith('-')) {
    negate = !negate;
    working = working.slice(1).trim();
  }
  if (working.startsWith('+')) {
    working = working.slice(1).trim();
  }

  // Strip currency symbols
  working = working.replace(/^[£€¥₹$]/, '').trim();

  // Strip trailing percent sign
  const isPercent = working.endsWith('%');
  if (isPercent) {
    working = working.slice(0, -1).trim();
  }

  // Strip trailing duration units (we parse just the numeric part)
  working = working.replace(/\s*(ms|s|m|h|d|hrs?|mins?|secs?|days?)$/i, '').trim();

  // Remove thousands separators (commas)
  working = working.replace(/,/g, '');

  // Try to parse as a number
  const num = Number(working);
  if (isNaN(num) || !isFinite(num) || working === '') {
    return null;
  }

  return negate ? -num : num;
}

/**
 * Parse a metric change between two text values
 */
function parseMetricChange(
  fromText: string,
  toText: string,
  elementId: string,
  label: string
): MetricChange | null {
  const fromNum = parseNumericValue(fromText);
  const toNum = parseNumericValue(toText);

  let numericDelta: number | undefined;
  let percentChange: number | undefined;
  let significant = false;

  if (fromNum !== null && toNum !== null) {
    numericDelta = toNum - fromNum;

    if (fromNum !== 0) {
      percentChange = ((toNum - fromNum) / Math.abs(fromNum)) * 100;
    }

    // Significant if >10% change, sign flip, or from/to zero
    if (percentChange !== undefined && Math.abs(percentChange) > 10) {
      significant = true;
    }
    if (fromNum > 0 && toNum < 0) significant = true;
    if (fromNum < 0 && toNum > 0) significant = true;
    if (fromNum === 0 && toNum !== 0) significant = true;
    if (fromNum !== 0 && toNum === 0) significant = true;
  } else {
    // Text changed but not parseable as numbers - still a change
    significant = fromText !== toText;
  }

  return {
    elementId,
    label,
    oldValue: fromText,
    newValue: toText,
    numericDelta,
    percentChange: percentChange !== undefined ? Math.round(percentChange * 100) / 100 : undefined,
    significant,
  };
}

// ============================================================================
// Status Classification
// ============================================================================

/**
 * Status progressions where later states are "better" (improved direction).
 * Each array is ordered from worst to best.
 */
const STATUS_PROGRESSIONS: string[][] = [
  [
    'failed',
    'error',
    'pending',
    'queued',
    'running',
    'in progress',
    'completed',
    'success',
    'done',
  ],
  ['disconnected', 'connecting', 'connected'],
  ['unhealthy', 'degraded', 'healthy'],
  ['offline', 'online'],
  ['inactive', 'active'],
  ['disabled', 'enabled'],
  ['down', 'up'],
  ['stopped', 'starting', 'started', 'running'],
  ['closed', 'open'],
  ['blocked', 'unblocked'],
  ['rejected', 'pending', 'approved'],
  ['critical', 'warning', 'info', 'ok'],
  ['red', 'yellow', 'green'],
];

/**
 * Classify whether a status change is an improvement, degradation, or neutral
 */
export function classifyStatusDirection(
  oldStatus: string,
  newStatus: string
): 'improved' | 'degraded' | 'neutral' {
  const oldLower = oldStatus.toLowerCase().trim();
  const newLower = newStatus.toLowerCase().trim();

  for (const progression of STATUS_PROGRESSIONS) {
    let oldIndex = -1;
    let newIndex = -1;

    for (let i = 0; i < progression.length; i++) {
      if (oldLower.includes(progression[i])) oldIndex = i;
      if (newLower.includes(progression[i])) newIndex = i;
    }

    if (oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) {
      return newIndex > oldIndex ? 'improved' : 'degraded';
    }
  }

  return 'neutral';
}

// ============================================================================
// Content Change Summary
// ============================================================================

/**
 * Generate a concise, actionable summary of content changes
 */
function generateContentChangeSummary(
  textChanges: TextChange[],
  metricChanges: MetricChange[],
  statusChanges: StatusChange[]
): string {
  const parts: string[] = [];

  // Count text changes by type
  const modified = textChanges.filter((t) => t.changeType === 'modified').length;
  const added = textChanges.filter((t) => t.changeType === 'added').length;
  const removed = textChanges.filter((t) => t.changeType === 'removed').length;

  // Heading changes
  const headingChanges = textChanges.filter(
    (t) => HEADING_CONTENT_TYPES.has(t.contentType) || t.contentType === 'heading'
  );
  if (headingChanges.length > 0) {
    parts.push(`${headingChanges.length} heading${headingChanges.length > 1 ? 's' : ''} changed`);
  }

  // Metric changes
  if (metricChanges.length > 0) {
    const significantMetrics = metricChanges.filter((m) => m.significant);
    if (significantMetrics.length > 0) {
      parts.push(
        `${significantMetrics.length} metric${significantMetrics.length > 1 ? 's' : ''} changed significantly`
      );
    } else {
      parts.push(`${metricChanges.length} metric${metricChanges.length > 1 ? 's' : ''} changed`);
    }
  }

  // Status changes
  if (statusChanges.length > 0) {
    const degraded = statusChanges.filter((s) => s.direction === 'degraded');
    const improved = statusChanges.filter((s) => s.direction === 'improved');

    if (degraded.length > 0) {
      parts.push(`${degraded.length} status${degraded.length > 1 ? 'es' : ''} degraded`);
    }
    if (improved.length > 0) {
      parts.push(`${improved.length} status${improved.length > 1 ? 'es' : ''} improved`);
    }
    const neutral = statusChanges.length - degraded.length - improved.length;
    if (neutral > 0 && degraded.length === 0 && improved.length === 0) {
      parts.push(`${neutral} status${neutral > 1 ? 'es' : ''} changed`);
    }
  }

  // General text changes (excluding headings already counted)
  const otherModified = modified - headingChanges.filter((h) => h.changeType === 'modified').length;
  if (otherModified > 0) {
    parts.push(`${otherModified} text${otherModified > 1 ? ' values' : ' value'} modified`);
  }

  if (added > 0) {
    parts.push(`${added} content${added > 1 ? ' elements' : ' element'} added`);
  }

  if (removed > 0) {
    parts.push(`${removed} content${removed > 1 ? ' elements' : ' element'} removed`);
  }

  if (parts.length === 0) {
    return 'No content changes';
  }

  return parts.join(', ');
}

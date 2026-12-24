/**
 * Screen analysis: everything actionable about the current screen in one
 * answer, for `GET /ai/analyze`.
 *
 * ONE producer for every door: the in-process handler sets
 * (`../server/handlers.ts`) and the page's relay command
 * (`../react/commandHandlers.ts` `getScreenAnalysis`).
 */

import type { ControlSnapshot } from '../control/types';
import { SemanticSnapshotManager } from './semantic-snapshot';
import type {
  AggregatedErrors,
  AIDiscoveredElement,
  CompactElement,
  CompactModal,
  CompactToast,
  GroupedElements,
  LoadingState,
  ScreenAnalysis,
} from './types';

/**
 * Transform an AIDiscoveredElement into a CompactElement.
 * Truncates text to 200 chars, uses [x,y,w,h] bounds tuple.
 */
function toCompactElement(el: AIDiscoveredElement): CompactElement {
  const compact: CompactElement = {
    id: el.id,
    type: el.type,
    visible: el.state.visible,
    enabled: el.state.enabled,
    actions: el.actions,
    ...(el.state.value !== undefined ? { value: el.state.value } : {}),
  };
  if (el.state.visibilityReason) compact.visibilityReason = el.state.visibilityReason;
  if (el.label) compact.label = el.label;
  if (el.state.textContent) {
    compact.text =
      el.state.textContent.length > 200 ? el.state.textContent.slice(0, 200) : el.state.textContent;
  }
  if (el.semanticType) compact.semanticType = el.semanticType;
  if (el.state.rect) {
    compact.bounds = [el.state.rect.x, el.state.rect.y, el.state.rect.width, el.state.rect.height];
  }
  return compact;
}

/**
 * Build the screen analysis of one control snapshot.
 *
 * @param controlSnapshot - The registry's own snapshot (`createSnapshot()`).
 * @param options.inFlightRequests - Requests in flight now, when a network
 *   tracker is running. Without one the count reads 0.
 */
export function buildScreenAnalysis(
  controlSnapshot: ControlSnapshot,
  options: { inFlightRequests?: number } = {}
): ScreenAnalysis {
  // Its own manager, so a read here never records into the `/ai/diff` history
  // and never runs the page's semantic contributors.
  const semanticSnapshot = new SemanticSnapshotManager().createSnapshot(controlSnapshot);

  // The snapshot's own summary: `createSnapshot` ran `generatePageSummary` over
  // §4.6-branded elements from its own converter (label and description
  // re-scrubbed by verdict). Re-deriving it here from plain-string elements
  // would launder `description`.
  const summary = semanticSnapshot.summary;

  // Transform elements into compact grouped format
  const interactive: CompactElement[] = [];
  const content: CompactElement[] = [];
  const media: CompactElement[] = [];

  for (const el of semanticSnapshot.elements) {
    const compact = toCompactElement(el);
    const category = el.category || 'content';
    if (category === 'interactive') {
      interactive.push(compact);
    } else if (category === 'media') {
      media.push(compact);
    } else {
      content.push(compact);
    }
  }

  const elements: GroupedElements = { interactive, content, media };

  // Page info — prefer semantic, fallback to control
  const page = {
    url: semanticSnapshot.page?.url || controlSnapshot.page?.url || '',
    title: semanticSnapshot.page?.title || controlSnapshot.page?.title || '',
    type: semanticSnapshot.page?.pageType,
  };

  // Viewport from control snapshot
  const viewport = controlSnapshot.viewport
    ? {
        width: controlSnapshot.viewport.viewportWidth,
        height: controlSnapshot.viewport.viewportHeight,
        scrollX: controlSnapshot.viewport.scrollX,
        scrollY: controlSnapshot.viewport.scrollY,
        canScrollDown: controlSnapshot.viewport.canScrollDown,
      }
    : undefined;

  // Modals from semantic snapshot
  const modals: CompactModal[] = semanticSnapshot.activeModals.map((m) => {
    const compact: CompactModal = {
      id: m.id,
      type: m.type,
      blocking: m.blocking,
    };
    if (m.title) compact.title = m.title;
    if (m.closeButton) compact.closeButton = m.closeButton;
    if (m.primaryAction) compact.primaryAction = m.primaryAction;
    return compact;
  });

  // Aggregate errors from forms + control snapshot errorSummary
  const validationErrors: string[] = [];
  for (const form of semanticSnapshot.forms) {
    for (const field of form.fields) {
      if (field.error) {
        validationErrors.push(`${field.label}: ${field.error}`);
      }
    }
  }
  const errorSummary = controlSnapshot.errorSummary;
  const errors: AggregatedErrors = {
    count: errorSummary?.errorCount ?? 0,
    health: errorSummary?.health ?? 'healthy',
    validationErrors,
    runtimeError: errorSummary?.mostRecentError?.message,
    hasErrorOverlay: (errorSummary?.errorOverlays?.length ?? 0) > 0,
  };

  // Toasts from control snapshot (CapturedToast typed via SnapshotToastContext)
  const toasts: CompactToast[] =
    controlSnapshot.toasts?.active.map((t) => {
      const compact: CompactToast = {
        id: t.id,
        message: t.message,
        dismissible: t.hasAction ?? false,
      };
      if (t.level) compact.level = t.level;
      return compact;
    }) ?? [];

  // Loading state
  const inFlightRequests = options.inFlightRequests ?? 0;
  const activeWorkflows = controlSnapshot.activeRuns?.length ?? 0;
  const loading: LoadingState = {
    isLoading: inFlightRequests > 0 || activeWorkflows > 0,
    inFlightRequests,
    activeWorkflows,
  };

  return {
    page,
    viewport,
    summary,
    elements,
    forms: semanticSnapshot.forms,
    modals,
    errors,
    toasts,
    loading,
    focusedElement: semanticSnapshot.focusedElement,
    elementCounts: semanticSnapshot.elementCounts,
    timestamp: Date.now(),
  };
}

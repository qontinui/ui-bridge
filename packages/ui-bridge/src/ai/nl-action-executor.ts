/**
 * Natural Language Action Executor
 *
 * Executes parsed natural language actions by searching for elements
 * and performing the requested actions with confidence scoring.
 */

import type {
  ActionActuation,
  RegisteredElement,
  ElementState,
  StandardAction,
  WaitOptions,
} from '../core/types';
import type { ActionExecutor, ControlActionResponse, DiscoveredElement } from '../control/types';
import type {
  NLActionRequest,
  NLActionResponse,
  ParsedAction,
  SearchCriteria,
  AIDiscoveredElement,
  AIErrorContext,
  SearchResult,
} from './types';
import {
  parseNLInstruction,
  describeAction,
  validateParsedAction,
  isPageScroll,
  NL_PAGE_SCROLL_STEP,
  timedWaitMs,
} from './nl-action-parser';
import { SearchEngine, type SearchEngineConfig } from './search-engine';
import { createErrorContext } from './error-context';
import { trustDeveloperContent } from '../core/redaction';
import { isVisibilityUnmeasured } from '../core/element-state';
import {
  buildActionFailureDetails,
  DIAGNOSTICS,
  getRecoverySuggestions,
  type UiBridgeErrorCode,
} from '../diagnostics';

/**
 * Configuration for the NL action executor
 */
export interface NLActionExecutorConfig {
  /** Default confidence threshold for element matching */
  defaultConfidenceThreshold: number;
  /** Default timeout for actions */
  defaultTimeout: number;
  /** Maximum alternatives to return on failure */
  maxAlternatives: number;
  /** Search engine configuration */
  searchConfig?: Partial<SearchEngineConfig>;
  /** Enable verbose logging */
  verbose: boolean;
}

/**
 * Default executor configuration
 */
export const DEFAULT_EXECUTOR_CONFIG: NLActionExecutorConfig = {
  defaultConfidenceThreshold: 0.7,
  defaultTimeout: 5000,
  maxAlternatives: 3,
  verbose: false,
};

/** `failure`, carrying the actuation of the action that failed when it was dispatched. */
function withActuation(error: unknown, failure: NLActionResponse): NLActionResponse {
  return error instanceof ActionFailedError && error.actuation
    ? { ...failure, actuation: error.actuation }
    : failure;
}

/**
 * An action or wait that answered it did not succeed, with the code the action
 * executor named for it, if any, and how it ran if it was dispatched.
 */
class ActionFailedError extends Error {
  readonly errorCode?: string;
  readonly actuation?: ActionActuation;
  /** The executor's advice, rendered with this failure's own values. */
  readonly suggestions: string[];

  constructor(response: Pick<ControlActionResponse, 'error' | 'failureDetails' | 'actuation'>) {
    super(response.error || 'Action failed');
    this.name = 'ActionFailedError';
    this.errorCode = response.failureDetails?.errorCode;
    this.actuation = response.actuation;
    this.suggestions = (response.failureDetails?.suggestedActions ?? []).map((a) => a.suggestion);
  }
}

/** The action executor's own code when it is a catalog code, else `UB-ACTION-FAILED`. */
function failureCodeOf(error: unknown): UiBridgeErrorCode {
  const code = error instanceof ActionFailedError ? error.errorCode : undefined;
  return isCatalogCode(code) ? code : 'UB-ACTION-FAILED';
}

/** The advice that came with the action executor's failure, if any. */
function adviceOf(error: unknown): string[] {
  return error instanceof ActionFailedError ? error.suggestions : [];
}

function isCatalogCode(code: string | undefined): code is UiBridgeErrorCode {
  return code !== undefined && Object.prototype.hasOwnProperty.call(DIAGNOSTICS, code);
}

/**
 * What each condition of "wait for X to be <condition>" waits on. The explicit
 * `false`s turn off the `visible` and `enabled` conditions a wait has by
 * default; with them on, a wait for hidden or disabled could never be met.
 */
const WAIT_CONDITIONS: Readonly<Record<string, WaitOptions>> = (() => {
  const visible: WaitOptions = { visible: true };
  const hidden: WaitOptions = { visible: false, enabled: false, state: { visible: false } };
  return {
    visible,
    shown: visible,
    displayed: visible,
    loaded: visible,
    hidden,
    gone: hidden,
    invisible: hidden,
    'not visible': hidden,
    'no longer visible': hidden,
    enabled: { visible: false, enabled: true },
    disabled: { visible: false, enabled: false, state: { enabled: false } },
    focused: { visible: false, enabled: false, focused: true },
  };
})();

/** The wait options for a parsed wait condition; undefined when it names none we know. */
function waitOptionsFor(condition: string | undefined): WaitOptions | undefined {
  const key = condition === undefined ? 'visible' : condition.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(WAIT_CONDITIONS, key)
    ? WAIT_CONDITIONS[key]
    : undefined;
}

/**
 * Natural Language Action Executor
 */
export class NLActionExecutor {
  private config: NLActionExecutorConfig;
  private searchEngine: SearchEngine;
  private actionExecutor: ActionExecutor | null = null;
  private elements: Array<DiscoveredElement | RegisteredElement> = [];

  constructor(config: Partial<NLActionExecutorConfig> = {}) {
    this.config = { ...DEFAULT_EXECUTOR_CONFIG, ...config };
    this.searchEngine = new SearchEngine(this.config.searchConfig);
  }

  /**
   * Set the action executor for performing DOM actions
   */
  setActionExecutor(executor: ActionExecutor): void {
    this.actionExecutor = executor;
  }

  /**
   * Update available elements for search
   */
  updateElements(elements: Array<DiscoveredElement | RegisteredElement>): void {
    this.elements = elements;
    this.searchEngine.updateElements(elements);
  }

  /**
   * Execute a natural language instruction
   */
  async execute(request: NLActionRequest): Promise<NLActionResponse> {
    const startTime = performance.now();
    const threshold = request.confidenceThreshold ?? this.config.defaultConfidenceThreshold;

    // Parse the instruction
    const parsed = parseNLInstruction(request.instruction);

    if (!parsed) {
      return this.createFailureResponse(
        startTime,
        'UB-PARSE-ERROR',
        `Could not parse instruction: "${request.instruction}"`,
        request.instruction,
        [],
        threshold
      );
    }

    // Validate the parsed action
    const validation = validateParsedAction(parsed);
    if (!validation.valid) {
      return this.createFailureResponse(
        startTime,
        'UB-VALIDATION-ERROR',
        validation.errors.join('; '),
        request.instruction,
        [],
        threshold
      );
    }

    // "scroll down" names no element: scroll the page instead of searching
    // for an element called "down".
    if (isPageScroll(parsed))
      return this.scrollPage(parsed, request.instruction, threshold, startTime);

    const waitMs = timedWaitMs(parsed);
    if (waitMs !== undefined) {
      const limit = request.timeout ?? this.config.defaultTimeout;
      return this.pause(parsed, waitMs, limit, threshold, startTime);
    }

    // Build search criteria from parsed action
    const searchCriteria = this.buildSearchCriteria(parsed);

    // Search for the target element
    const searchResponse = this.searchEngine.search(searchCriteria);

    if (!searchResponse.bestMatch) {
      return this.createFailureResponse(
        startTime,
        'UB-ELEM-NOT-FOUND',
        `Could not find element matching: "${parsed.targetDescription}"`,
        request.instruction,
        searchResponse.results,
        threshold,
        searchCriteria
      );
    }

    // Check confidence threshold
    if (searchResponse.bestMatch.confidence < threshold) {
      const alternatives = searchResponse.results.slice(0, this.config.maxAlternatives);
      return this.createFailureResponse(
        startTime,
        'UB-LOW-CONFIDENCE',
        `Best match confidence (${(searchResponse.bestMatch.confidence * 100).toFixed(0)}%) is below threshold (${(threshold * 100).toFixed(0)}%)`,
        request.instruction,
        alternatives,
        threshold,
        searchCriteria,
        searchResponse.bestMatch
      );
    }

    // Execute the action
    try {
      const result = await this.performAction(
        parsed,
        searchResponse.bestMatch.element,
        request.timeout ?? this.config.defaultTimeout
      );

      return {
        success: true,
        executedAction: describeAction(parsed),
        elementUsed: searchResponse.bestMatch.element,
        confidence: searchResponse.bestMatch.confidence,
        elementState: result.elementState,
        actuation: result.actuation,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const alternatives = searchResponse.results
        .filter((r) => r !== searchResponse.bestMatch)
        .slice(0, this.config.maxAlternatives);

      return withActuation(
        error,
        this.createFailureResponse(
          startTime,
          failureCodeOf(error),
          errorMessage,
          request.instruction,
          alternatives,
          threshold,
          searchCriteria,
          searchResponse.bestMatch,
          adviceOf(error)
        )
      );
    }
  }

  /**
   * Execute a parsed action directly (skip parsing)
   */
  async executeParsed(parsed: ParsedAction, threshold?: number): Promise<NLActionResponse> {
    const startTime = performance.now();
    const confidenceThreshold = threshold ?? this.config.defaultConfidenceThreshold;

    if (isPageScroll(parsed))
      return this.scrollPage(parsed, parsed.rawInstruction, confidenceThreshold, startTime);

    const waitMs = timedWaitMs(parsed);
    if (waitMs !== undefined) {
      const limit = this.config.defaultTimeout;
      return this.pause(parsed, waitMs, limit, confidenceThreshold, startTime);
    }

    // Build search criteria
    const searchCriteria = this.buildSearchCriteria(parsed);

    // Search for element
    const searchResponse = this.searchEngine.search(searchCriteria);

    if (!searchResponse.bestMatch) {
      return this.createFailureResponse(
        startTime,
        'UB-ELEM-NOT-FOUND',
        `Could not find element: "${parsed.targetDescription}"`,
        parsed.rawInstruction,
        [],
        confidenceThreshold,
        searchCriteria
      );
    }

    if (searchResponse.bestMatch.confidence < confidenceThreshold) {
      return this.createFailureResponse(
        startTime,
        'UB-LOW-CONFIDENCE',
        `Best match confidence too low`,
        parsed.rawInstruction,
        searchResponse.results.slice(0, this.config.maxAlternatives),
        confidenceThreshold,
        searchCriteria,
        searchResponse.bestMatch
      );
    }

    // Execute
    try {
      const result = await this.performAction(
        parsed,
        searchResponse.bestMatch.element,
        this.config.defaultTimeout
      );

      return {
        success: true,
        executedAction: describeAction(parsed),
        elementUsed: searchResponse.bestMatch.element,
        confidence: searchResponse.bestMatch.confidence,
        elementState: result.elementState,
        actuation: result.actuation,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
      };
    } catch (error) {
      return withActuation(
        error,
        this.createFailureResponse(
          startTime,
          failureCodeOf(error),
          error instanceof Error ? error.message : String(error),
          parsed.rawInstruction,
          searchResponse.results
            .filter((r) => r !== searchResponse.bestMatch)
            .slice(0, this.config.maxAlternatives),
          confidenceThreshold,
          searchCriteria,
          searchResponse.bestMatch,
          adviceOf(error)
        )
      );
    }
  }

  /**
   * Build search criteria from a parsed action.
   *
   * If `targetDescription` is `"element <kebab-id>"`, treat it as a direct
   * id lookup against the cached element registry — the planner uses this
   * form to bypass fuzzy label matching for elements with stable ids
   * (e.g. registered disclosures). Falls back to text + type-hint matching
   * for free-form descriptions.
   */
  private buildSearchCriteria(parsed: ParsedAction): SearchCriteria {
    const idMatch = parsed.targetDescription.match(/^element\s+([\w-]+)$/i);
    if (idMatch) {
      const id = idMatch[1];
      const exists = this.elements.some((el) => el.id === id);
      if (exists) {
        // Pin to this exact id; skip text/fuzzy/type so the search is
        // effectively a registry lookup with confidence 1.0.
        return { idPattern: id };
      }
      // Id-style instruction but no element with that id is in the
      // current page's registry — fall through to fuzzy matching so the
      // existing ELEMENT_NOT_FOUND failure path runs with the full
      // targetDescription, giving the caller useful diagnostics.
    }

    const criteria: SearchCriteria = {
      text: parsed.targetDescription,
      fuzzy: true,
      fuzzyThreshold: this.config.defaultConfidenceThreshold,
    };

    // Add type hints based on action
    switch (parsed.action) {
      case 'click':
      case 'doubleClick':
      case 'rightClick':
        // Could be button or link
        break;
      case 'type':
      case 'clear':
        // Should be an input
        criteria.type = 'input';
        break;
      case 'select':
        criteria.type = 'select';
        break;
      case 'check':
      case 'uncheck':
        criteria.type = 'checkbox';
        break;
    }

    return criteria;
  }

  /**
   * Perform the actual action on an element
   */
  private async performAction(
    parsed: ParsedAction,
    element: AIDiscoveredElement,
    timeout: number
  ): Promise<{ elementState: ElementState; actuation?: ActionActuation }> {
    if (!this.actionExecutor) {
      throw new Error('No action executor configured');
    }

    // Map parsed action to standard action
    const actionMap: Record<ParsedAction['action'], StandardAction | null> = {
      click: 'click',
      doubleClick: 'doubleClick',
      rightClick: 'rightClick',
      type: 'type',
      select: 'select',
      check: 'check',
      uncheck: 'uncheck',
      scroll: 'scroll',
      wait: null, // Special handling
      assert: null, // Special handling
      hover: 'hover',
      unhover: 'unhover',
      focus: 'focus',
      clear: 'clear',
    };

    // "scroll to X" is the only scroll pattern that carries no direction, and
    // it means "bring X into view", not "scroll X's container down 300px".
    const standardAction: StandardAction | null =
      parsed.action === 'scroll' && !parsed.scrollDirection
        ? 'scrollIntoView'
        : actionMap[parsed.action];

    if (!standardAction) {
      // Handle special actions
      if (parsed.action === 'wait') {
        const conditions = waitOptionsFor(parsed.waitCondition);
        if (!conditions) {
          const message = `Unsupported wait condition: "${parsed.waitCondition}". Use one of: ${Object.keys(WAIT_CONDITIONS).join(', ')}`;
          throw new ActionFailedError({
            error: message,
            failureDetails: buildActionFailureDetails('UB-PARSE-ERROR', message, {
              elementId: element.id,
            }),
          });
        }
        const waitResult = await this.actionExecutor.waitFor(element.id, {
          ...conditions,
          timeout,
        });
        if (!waitResult.met) {
          const message = waitResult.error || 'Wait condition not met';
          // Waited on visibility, and it was not measured: unknown, which is
          // neither "still hidden" nor "still visible".
          const awaitsVisibility =
            conditions.visible === true || conditions.state?.visible !== undefined;
          if (awaitsVisibility && isVisibilityUnmeasured(waitResult.state)) {
            throw new ActionFailedError({
              error: message,
              failureDetails: buildActionFailureDetails('UB-OBS-HIT-TEST-UNMEASURABLE', message, {
                elementId: element.id,
                visibilityReason: 'unmeasured',
              }),
            });
          }
          throw new Error(message);
        }
        return { elementState: waitResult.state! };
      }

      if (parsed.action === 'assert') {
        // Assertions are handled by the assertions module
        throw new Error('Use the assertions module for assert actions');
      }

      throw new Error(`Unsupported action: ${parsed.action}`);
    }

    // Build action request
    const actionRequest: {
      action: StandardAction;
      params?: Record<string, unknown>;
      waitOptions?: { visible?: boolean; enabled?: boolean; timeout?: number };
    } = {
      action: standardAction,
      waitOptions: {
        visible: true,
        enabled: true,
        timeout,
      },
    };

    // Add action-specific params.
    //
    // `clear: true` for type — NL "type 'X' in element Y" semantically means
    // *replace* the field with X, not append. The SDK's `performType` defaults
    // to appending; without clearing first, any pre-filled value (a previously-
    // selected project path, a stale draft, etc.) gets concatenated with the
    // new text and downstream validation fails on the malformed combined value.
    // Callers that need append behaviour should call executeAction directly
    // with `{clear: false}` rather than route through NL.
    if (standardAction === 'type' && parsed.value) {
      actionRequest.params = { text: parsed.value, clear: true };
    } else if (standardAction === 'select' && parsed.value) {
      actionRequest.params = { value: parsed.value };
    } else if (standardAction === 'scroll' && parsed.scrollDirection) {
      actionRequest.params = { direction: parsed.scrollDirection };
    }

    // Execute the action
    const response = await this.actionExecutor.executeAction(element.id, actionRequest);

    if (!response.success) {
      throw new ActionFailedError(response);
    }

    return { elementState: response.elementState!, actuation: response.actuation };
  }

  /**
   * Scroll the page for a page-level scroll ("scroll down"). It goes through
   * the configured action executor with the `document` page sentinel, which
   * every executor resolves to the page scroll container, so the scroll runs
   * wherever the executor does — not on this process's `window`, which a
   * standalone (Node) server does not have. No element is involved, so
   * `elementUsed` is a `page` placeholder rather than a match.
   */
  private async scrollPage(
    parsed: ParsedAction & { scrollDirection: NonNullable<ParsedAction['scrollDirection']> },
    instruction: string,
    threshold: number,
    startTime: number
  ): Promise<NLActionResponse> {
    try {
      if (!this.actionExecutor) {
        throw new Error('No action executor configured');
      }
      const response = await this.actionExecutor.executeAction(PAGE_SCROLL_SENTINEL, {
        action: 'scroll',
        params: { direction: parsed.scrollDirection, amount: NL_PAGE_SCROLL_STEP },
      });
      if (!response.success) {
        throw new ActionFailedError(response);
      }
      const page = placeholderElement('page', 'The page (page scroll)', true);
      return {
        success: true,
        executedAction: describeAction(parsed),
        elementUsed: page,
        confidence: 1,
        elementState: response.elementState ?? page.state,
        actuation: response.actuation,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return withActuation(
        error,
        this.createFailureResponse(
          startTime,
          failureCodeOf(error),
          errorMessage,
          instruction,
          [],
          threshold,
          undefined,
          undefined,
          adviceOf(error)
        )
      );
    }
  }

  /**
   * Sit out a timed wait ("wait 2 seconds"). No element is searched for, so
   * `elementUsed` is a `page` placeholder. A wait longer than the action
   * timeout is refused before it starts.
   */
  private async pause(
    parsed: ParsedAction,
    waitMs: number,
    limitMs: number,
    threshold: number,
    startTime: number
  ): Promise<NLActionResponse> {
    if (waitMs > limitMs) {
      return this.createFailureResponse(
        startTime,
        'UB-VALIDATION-ERROR',
        `A wait of ${waitMs}ms is longer than the ${limitMs}ms action timeout`,
        parsed.rawInstruction,
        [],
        threshold
      );
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    const page = placeholderElement('page', 'The page (timed wait)', true);
    return {
      success: true,
      executedAction: describeAction(parsed),
      elementUsed: page,
      confidence: 1,
      elementState: page.state,
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
    };
  }

  /**
   * Create a failure response with suggestions
   */
  private createFailureResponse(
    startTime: number,
    errorCode: UiBridgeErrorCode,
    errorMessage: string,
    instruction: string,
    alternatives: SearchResult[],
    threshold: number,
    searchCriteria?: SearchCriteria,
    nearestMatch?: SearchResult,
    executorAdvice: string[] = []
  ): NLActionResponse {
    // Generate suggestions
    const suggestions = this.generateSuggestions(
      errorCode,
      instruction,
      alternatives,
      nearestMatch,
      executorAdvice
    );

    // Create a dummy element for the response
    const dummyElement: AIDiscoveredElement =
      nearestMatch?.element || placeholderElement('not-found', 'Element not found', false);

    return {
      success: false,
      executedAction: instruction,
      elementUsed: dummyElement,
      confidence: nearestMatch?.confidence || 0,
      elementState: dummyElement.state,
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      error: errorMessage,
      errorCode,
      suggestions,
      alternatives: alternatives.slice(0, this.config.maxAlternatives),
    };
  }

  /**
   * Generate recovery suggestions
   */
  private generateSuggestions(
    errorCode: UiBridgeErrorCode,
    instruction: string,
    alternatives: SearchResult[],
    nearestMatch?: SearchResult,
    executorAdvice: string[] = []
  ): string[] {
    const suggestions: string[] = [];

    switch (errorCode) {
      case 'UB-PARSE-ERROR':
        suggestions.push('Try using a simpler phrase like "click Submit button"');
        suggestions.push(
          'Ensure the instruction follows patterns like "click X" or "type Y into X"'
        );
        break;

      case 'UB-ELEM-NOT-FOUND':
        if (alternatives.length > 0) {
          suggestions.push(`Did you mean: "${alternatives[0].element.description}"?`);
        }
        suggestions.push('Check if the element is visible on the page');
        suggestions.push('Try using a more specific description');
        break;

      case 'UB-LOW-CONFIDENCE':
        if (nearestMatch) {
          suggestions.push(
            `Found "${nearestMatch.element.description}" with ${(nearestMatch.confidence * 100).toFixed(0)}% confidence`
          );
        }
        suggestions.push('Try using the exact text shown on the element');
        suggestions.push('Lower the confidence threshold if this match is correct');
        break;

      case 'UB-ACTION-FAILED':
        suggestions.push('Check if the element is enabled');
        suggestions.push('Wait for any loading to complete');
        suggestions.push('Ensure no modal or overlay is blocking the element');
        break;

      default:
        // A code with no advice of its own here gets the catalog's: as the
        // executor rendered it, else the raw text.
        suggestions.push(
          ...(executorAdvice.length > 0
            ? executorAdvice
            : getRecoverySuggestions(errorCode).map((r) => r.suggestion))
        );
    }

    return suggestions;
  }

  /**
   * Get rich error context for debugging
   */
  getErrorContext(
    errorCode: UiBridgeErrorCode,
    instruction: string,
    searchCriteria?: SearchCriteria,
    nearestMatch?: SearchResult
  ): AIErrorContext {
    return createErrorContext(errorCode, instruction, this.elements, searchCriteria, nearestMatch);
  }
}

/**
 * The virtual element id every action executor resolves, for a `scroll`, to
 * the page scroll container.
 */
const PAGE_SCROLL_SENTINEL = 'document';

/**
 * Create a default NL action executor
 */
export function createNLActionExecutor(config?: Partial<NLActionExecutorConfig>): NLActionExecutor {
  return new NLActionExecutor(config);
}

/**
 * A stand-in for `elementUsed` when no registered element took part: an
 * element that was never found, or the page itself for a window scroll.
 */
export function placeholderElement(
  id: string,
  description: string,
  visible: boolean
): AIDiscoveredElement {
  return {
    id,
    type: 'unknown',
    tagName: 'unknown',
    actions: [],
    state: {
      visible,
      // There is no DOM node to read: not enabled, and neither disabled signal
      // is asserted.
      enabled: false,
      disabled: false,
      ariaDisabled: false,
      // No DOM node, so no `aria-busy` attribute: the default reading.
      ariaBusy: false,
      focused: false,
      rect: { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 },
    },
    registered: false,
    description: trustDeveloperContent(description),
    aliases: [],
    suggestedActions: [],
  };
}

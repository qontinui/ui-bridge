/**
 * The `GET /capabilities` listing: what a caller can ask of the SDK. Built from
 * the route table: every route in the route table is listed, and no other.
 * Both handler sets answer it.
 */

import { UI_BRIDGE_ROUTES } from './types';
import type {
  CapabilitiesResponse,
  EndpointCategory,
  EndpointInfo,
  UIBridgeServerHandlers,
} from './types';

interface CategoryEntry {
  description: string;
  /** What each handler's route does. An alias route takes its handler's text. */
  handlers: Partial<Record<keyof UIBridgeServerHandlers, string>>;
}

const CATEGORIES: Record<string, CategoryEntry> = {
  elements: {
    description: 'Discover, inspect, and interact with UI elements',
    handlers: {
      getElements: 'List all registered elements',
      getElement: 'Get element details by ID',
      getElementState: 'Get element state',
      getElementReactState: 'Get React props and fiber state for element',
      getElementCapture: 'Structural capture (matches_isolated_render) rooted at the element',
      executeElementAction: 'Execute action on element',
      expectElement: 'Wait for an element predicate to hold (422 when it does not)',
      rankElements: 'Rank registered elements against a natural language query',
      controlBatch: 'Execute an ordered batch of action, componentAction, wait and snapshot steps',
    },
  },
  components: {
    description: 'Inspect and interact with UI components',
    handlers: {
      getComponents: 'List all registered components',
      getComponent: 'Get component details by ID',
      getComponentState: 'Get component state',
      getComponentCapture: 'Structural capture (matches_isolated_render) of the component',
      invokeComponentAction: 'Execute action on component',
      predictComponentAction: 'Predict the effect of a component action without running it',
    },
  },
  discovery: {
    description: 'Find elements and capture page snapshots',
    handlers: {
      find: 'Find elements matching criteria',
      discover: 'Discover elements (deprecated, use /control/find)',
      getControlSnapshot: 'Capture full control snapshot',
      getStateSummary: 'Get a flat digest of whether the page is in a sensible state now',
      getWorkflows: 'List all workflows',
      runWorkflow: 'Run a workflow',
      getWorkflowStatus: 'Get workflow run status',
    },
  },
  navigation: {
    description: 'Page navigation controls',
    handlers: {
      pageRefresh: 'Refresh current page',
      pageNavigate: 'Navigate to URL',
      pageGoBack: 'Navigate back',
      pageGoForward: 'Navigate forward',
      getRoutes: "List the routes the app's navigation adapter declares",
      navigateByAdapter: "Navigate through the app's navigation adapter",
    },
  },
  page: {
    description: 'Act on the page without a registered element',
    handlers: {
      pageEvaluate: 'Evaluate a script in the page',
      pageScroll: 'Scroll the page',
      clickByText: 'Click the element showing a text',
      clickBySelector: 'Click the element a CSS selector matches',
      typeInto: 'Type into the field a CSS selector matches',
      readValue: 'Read the value of the field a CSS selector matches',
      findByText: 'Find the elements showing a text',
      sendKeysToPage: 'Send a key sequence to the document',
      mediaOverride: "Swap one image slot's source in place (dev control)",
      mediaOverrideRestore: 'Restore one image override, or all (dev control)',
      mediaOverrideList: 'List the active image overrides (dev control)',
      textVisibility: 'Hide or restore every glyph on the page (dev control)',
    },
  },
  ai: {
    description: 'AI-native search, execution, assertions, and semantic analysis',
    handlers: {
      aiSearch: 'Search elements using natural language',
      aiFind: 'Find element by natural language query',
      aiExecute: 'Execute action via natural language',
      aiAssert: 'Assert UI condition',
      aiAssertBatch: 'Assert multiple UI conditions',
      getSemanticSnapshot: 'Get semantic snapshot of current page',
      getSemanticDiff:
        'Get semantic diff since last snapshot, or since `?since=`: a snapshotId, or a timestamp in ms (the newest retained snapshot at or before it); a since naming none of the 10 retained snapshots is refused UB-VALIDATION-ERROR',
      getPageSummary: 'Get natural language page summary',
      getScreenAnalysis:
        'Get everything actionable about the screen in one answer: grouped elements, forms, modals, errors, toasts and loading state',
      aiSemanticSearch: 'Search using semantic embeddings',
    },
  },
  change_tracking: {
    description: 'Track, diff, and analyze UI changes',
    handlers: {
      executeWithDiff: 'Execute action and capture diff',
      waitForChange: 'Wait for UI change matching predicate',
      waitForElementByCondition: 'Wait for a registered element to meet a condition',
      waitForElementRegistered: 'Wait for an element to be registered, visible or laid out',
      waitForRouteChange: 'Wait for the page to change route',
      categorizeLastDiff: 'Categorize the last diff',
      getScopedDiff: 'Get diff scoped to element/region',
      summarizeDiff: 'Summarize diff within token budget',
      analyzeStructuredChanges: 'Analyze structured changes (tables, lists)',
      enableChangeBuffer:
        'Enable the change buffer: record what each action run with a diff changed (see `GET /control/changes/since`) and, over the relay, the page mutations too (see drain)',
      disableChangeBuffer: 'Disable change buffer',
      drainChangeBuffer:
        'Take the buffered changes out of the buffer. Over the relay these are the page mutations, and the entries that `GET /control/changes/since` answers stay',
      getChangeBufferSize: 'Count what drain would answer: over the relay, the page mutations',
      getChangesSince:
        'Get what execute-with-diff actions changed since a timestamp (in process, wait-for-change too), without draining. An action run without a diff is not recorded',
      saveBookmark: 'Save snapshot bookmark',
      listBookmarks: 'List all bookmarks',
      getBookmark: 'Get bookmark by name',
      deleteBookmark: 'Delete bookmark',
      diffFromBookmark: 'Get diff from bookmark',
    },
  },
  idle_detection: {
    description: 'Detect and wait for UI idle states',
    handlers: {
      getIdleStatus: 'Get composite idle status',
      waitForIdle: 'Wait for UI to become idle',
      waitForTargets: 'Wait for specific idle targets',
      getIdleSignalStatus: 'Get idle status for specific signal',
      waitForSignalIdle: 'Wait for specific signal to become idle',
    },
  },
  network: {
    description: 'Monitor network requests',
    handlers: {
      getNetworkRequests: 'List network requests',
      getNetworkRequestsInFlight: 'List in-flight requests',
      waitForNetworkRequest: 'Wait for network request matching criteria',
      getNetworkRequest: 'Get network request details',
      getNetworkChains: 'Get network request chains',
    },
  },
  forms: {
    description: 'Form state inspection, filling, and diffing',
    handlers: {
      getForms: 'Get all form states',
      fillForm: 'Fill form fields',
      snapshotForms: 'Capture form snapshot',
      diffForms: 'Diff two form snapshots',
    },
  },
  design: {
    description: 'Design review, style auditing, and quality evaluation',
    handlers: {
      getElementStyles: 'Get element computed styles',
      getElementStateStyles: 'Get element styles across interaction states',
      getDesignSnapshot: 'Capture design snapshot',
      getResponsiveSnapshots:
        'Capture design snapshots at constrained root widths (method ' +
        "'document-width-constraint': @media width queries do not re-evaluate)",
      setViewportConstraints: "Constrain the page's root width, or lift the constraint",
      runDesignAudit:
        "Audit against the provided or loaded style guide (mode 'style-guide'), " +
        "else built-in heuristics (mode 'heuristic')",
      loadStyleGuide: 'Load style guide configuration',
      getStyleGuide: 'Get current style guide',
      clearStyleGuide: 'Clear style guide',
      inferStyleGuide: 'Infer a draft style guide and token inventory from computed styles',
      diffDesignTokens: 'Report drift between computed styles and declared design tokens',
      compareDesigns: 'Compare a target page with a reference, dimension by dimension (no total)',
      styleFingerprint: 'A per-component style vector, and its distance to another',
      evaluateQuality: 'Evaluate UI quality',
      getQualityContexts: 'List quality evaluation contexts',
      saveBaseline: 'Save quality baseline',
      diffBaseline: 'Diff against quality baseline',
    },
  },
  debug: {
    description: 'Debugging tools, diagnostics, and error tracking',
    handlers: {
      getActionHistory: 'Get action history',
      getMetrics: 'Get bridge metrics',
      highlightElement: 'Highlight element in UI',
      getElementTree: 'Get element tree structure',
      getElementHistory: 'Get element event history',
      getRecentEffects: 'Get recent predicted and verified action effects',
      getConsoleErrors: 'Get captured console errors',
      clearConsoleErrors: 'Clear captured console errors',
      getPerformanceEntries: 'Get performance entries',
      clearPerformanceEntries: 'Clear performance entries',
      getBrowserEvents: 'Get captured browser events',
      getTimeline: 'Get error timeline',
      getHealthReport: 'Get health score report',
      startErrorSession: 'Start error tracking session',
      endErrorSession: 'End error tracking session',
      getErrorSessions: 'List error sessions',
      captureErrorBaseline: 'Capture error baseline',
      compareErrorBaseline: 'Compare against error baseline',
      getErrorSnapshots: 'Get auto-captured error snapshots',
      getErrorReport: 'Get composite error report',
      getRenderLog: 'Get render log entries',
      clearRenderLog: 'Clear render log',
      captureSnapshot: 'Capture render snapshot',
      getRenderLogPath: 'Get render log file path',
    },
  },
  events: {
    description: 'Real-time event streaming via SSE',
    handlers: {},
  },
  annotations: {
    description: 'Element annotation CRUD, import/export, and coverage',
    handlers: {
      getAnnotations: 'Get all annotations',
      getAnnotation: 'Get annotation by element ID',
      setAnnotation: 'Set annotation for element',
      deleteAnnotation: 'Delete annotation',
      importAnnotations: 'Import annotations from config',
      exportAnnotations: 'Export all annotations',
      getAnnotationCoverage: 'Get annotation coverage report',
    },
  },
  state_management: {
    description: 'UI state machines, transitions, and navigation',
    handlers: {
      getStates: 'List all states',
      getActiveStates: 'Get active states',
      getStateSnapshot: 'Get state snapshot',
      findPath: 'Find path to target states',
      navigateTo: 'Navigate to target states',
      getState: 'Get state by ID',
      activateState: 'Activate state',
      deactivateState: 'Deactivate state',
      getStateGroups: 'List state groups',
      activateStateGroup: 'Activate state group',
      deactivateStateGroup: 'Deactivate state group',
      getTransitions: 'List all transitions',
      canExecuteTransition: 'Check if transition can execute',
      executeTransition: 'Execute transition',
    },
  },
  clipboard: {
    description: 'Read and write clipboard contents',
    handlers: {
      getClipboard: 'Read clipboard contents',
      setClipboard: 'Write to clipboard',
      clipboardRead: 'Read clipboard contents in the browser',
      clipboardWrite: 'Write to clipboard in the browser',
    },
  },
  undo_redo: {
    description: 'Undo/redo state inspection and execution',
    handlers: {
      getUndoState: 'Get undo/redo state',
      executeUndo: 'Execute undo',
      executeRedo: 'Execute redo',
    },
  },
  recovery: {
    description: 'Error recovery attempts',
    handlers: { attemptRecovery: 'Attempt error recovery' },
  },
  intents: {
    description: 'Intent-based action discovery and execution',
    handlers: {
      listIntents: 'List available intents',
      executeIntent: 'Execute intent by ID',
      executeNamedIntent: 'Execute the intent named in the URL',
      findIntent: 'Find intent matching query',
      registerIntent: 'Register new intent',
      deleteIntent: 'Delete intent by name',
      executeIntentFromQuery: 'Find and execute intent from query',
    },
  },
  specs: {
    description: 'Loaded spec configurations for runner discovery',
    handlers: { getSpecs: 'List all loaded specs' },
  },
  analysis: {
    description: 'Cross-app page analysis and structured data extraction',
    handlers: {
      analyzePageData: 'Analyze page data',
      analyzePageRegions: 'Analyze page regions',
      analyzeStructuredData: 'Analyze structured data on page',
      crossAppCompare: 'Compare data across apps',
    },
  },
  diagnostics: {
    description: 'Page-level health and occlusion diagnostics, and the error codes',
    handlers: {
      pageHealth: 'Diagnose empty content areas, broken layout, and stuck loading states',
      visibility: 'Occlusion sweep — which elements are covering which',
      getDiagnostics: "Get the SDK's own diagnostics",
      getDiagnosticsCatalog: 'List every error code and its remedy',
      getDiagnosticCode: 'Explain one error code',
    },
  },
  vision: {
    description: 'Screen capture and visual analysis, answered by the runner',
    handlers: {
      visionCapture: 'Capture the screen (runner only)',
      visionAnnotate: 'Capture the screen with its elements marked (runner only)',
      visionDiff: 'Diff two captures (runner only)',
      visionRaw: 'Get a raw capture (runner only)',
      visionExtract: 'Extract the visible text (runner only)',
      visionDescribe: 'Describe the screen in prose (runner only)',
      visionAnalyze: 'Run the visual analyzers (runner only)',
      visionAssert: 'Assert a visual condition (runner only)',
      visionBaseline: 'Save a visual baseline (runner only)',
      visionBaselinesList: 'List the visual baselines (runner only)',
      visionMutationOccurred: 'Report that the page changed (runner only)',
      visionCacheStream: 'Stream a cached capture (runner only)',
      visionHealth: 'Get the vision pipeline health (runner only)',
    },
  },
  system: {
    description: 'System and lifecycle endpoints',
    handlers: {
      receiveHeartbeat: 'Send heartbeat to keep connection alive',
      getCapabilities: 'Get API capabilities and endpoint listing',
      spawnHeadless: 'Open the app in a headless browser tab, where the server allows it',
      listWindows: "List the runner's windows (runner only)",
    },
  },
};

/** Served by the HTTP adapters ahead of the route table (`express.ts`, `nextjs.ts`, `standalone.ts`). */
const ADAPTER_STREAMS: EndpointInfo[] = [
  {
    method: 'GET',
    path: '/control/events/stream',
    description: 'SSE stream of bridge events',
  },
  {
    method: 'GET',
    path: '/control/changes/stream',
    description: 'SSE stream of UI changes',
  },
];

const QUERY_PARAMS: Partial<Record<keyof UIBridgeServerHandlers, Record<string, string>>> = {
  getConsoleErrors: {
    since: 'number (epoch ms) — filter errors after this timestamp',
    sinceId:
      'number — monotonic cursor id; return entries with id > sinceId (takes precedence over since)',
    limit: 'number (default 50, max 500) — max errors to return',
    group: 'boolean (default false) — group errors by fingerprint',
    groupBy: "'fingerprint' | 'message' | 'source' (default 'fingerprint') — grouping strategy",
  },
  getChangesSince: {
    since:
      'number (epoch ms) — only changes recorded at or after this timestamp; drop an entry when both its `recordedAt` and its `sequence` match one you have',
    limit:
      'number (default 100) — the newest changes to return; `omitted` counts the older ones left out',
  },
};

/** The whole listing. A route whose handler no category describes is listed under `other`. */
export function buildCapabilities(version: string): CapabilitiesResponse {
  const categories: Record<string, EndpointCategory> = {};
  const categoryOf = new Map<string, { category: string; description: string }>();
  for (const [category, { description, handlers }] of Object.entries(CATEGORIES)) {
    categories[category] = { description, endpoints: [] };
    for (const [handler, text] of Object.entries(handlers)) {
      categoryOf.set(handler, { category, description: text });
    }
  }
  categories.events.endpoints.push(...ADAPTER_STREAMS);

  for (const { method, path, handler } of UI_BRIDGE_ROUTES) {
    const described = categoryOf.get(handler);
    const category = described?.category ?? 'other';
    categories[category] ??= { description: 'Routes no category describes', endpoints: [] };
    const queryParams = QUERY_PARAMS[handler as keyof UIBridgeServerHandlers];
    categories[category].endpoints.push({
      method,
      path,
      description: described?.description ?? handler,
      ...(queryParams ? { queryParams } : {}),
    });
  }
  return { version, categories };
}

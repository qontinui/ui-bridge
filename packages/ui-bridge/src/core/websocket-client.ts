/**
 * WebSocket Client for UI Bridge
 *
 * Provides real-time communication with UI Bridge server.
 */

import type {
  BridgeEvent,
  BridgeEventType,
  BridgeSnapshot,
  WSClientConfig,
  WSClientMessage,
  WSConnectionState,
  WSServerMessage,
  WSSubscriptionOptions,
  ActionRequest,
  ActionResponse,
} from './types';
import type { ComponentActionRequest, WorkflowRunResponse } from '../control/types';

/**
 * Generate unique message ID
 */
function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

/**
 * WebSocket client for UI Bridge
 */
/**
 * A request the server answered `success: false`. `data` is what the server
 * sent beside the failure — for `executeWorkflow`, the run itself — and
 * `runId` is that run's id when it has one, so a caller that sees the run
 * fail or time out still knows which run it started.
 */
export class UIBridgeRequestError extends Error {
  readonly data?: unknown;
  readonly runId?: string;

  constructor(message: string, data?: unknown) {
    super(message);
    this.name = 'UIBridgeRequestError';
    if (data !== undefined) this.data = data;
    if (typeof data === 'object' && data !== null && 'runId' in data) {
      const { runId } = data;
      if (typeof runId === 'string' && runId) this.runId = runId;
    }
  }
}

/** How much longer than the server's verdict wait the client waits for its answer. */
export const WORKFLOW_ANSWER_GRACE_MS = 5_000;
/**
 * The server's default verdict wait (`DEFAULT_WORKFLOW_VERDICT_TIMEOUT_MS`).
 * A server configured to wait longer needs the caller to pass `timeoutMs`;
 * if the client gives up first it still rejects with the run's id, which the
 * server announces (`workflowStarted`) before it waits.
 */
const DEFAULT_WORKFLOW_WAIT_MS = 25_000;
/** The longest delay `setTimeout` honours; anything larger fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export class UIBridgeWSClient {
  private ws: WebSocket | null = null;
  private config: Required<WSClientConfig>;
  private state: WSConnectionState = 'disconnected';
  private clientId: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  /** Run ids a server announced (`workflowStarted`) for in-flight `executeWorkflow` requests. */
  private startedRuns = new Map<string, string>();
  private pendingRequests = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();

  // Event listeners
  private connectionListeners = new Set<(state: WSConnectionState) => void>();
  private eventListeners = new Map<BridgeEventType | '*', Set<(event: BridgeEvent) => void>>();
  private errorListeners = new Set<(error: Error) => void>();

  // Current subscriptions
  private subscriptions: WSSubscriptionOptions = {};

  constructor(config: WSClientConfig) {
    this.config = {
      url: config.url,
      tabId: config.tabId ?? '',
      autoReconnect: config.autoReconnect ?? true,
      reconnectDelay: config.reconnectDelay ?? 1000,
      maxReconnectAttempts: config.maxReconnectAttempts ?? 10,
      pingInterval: config.pingInterval ?? 30000,
      connectionTimeout: config.connectionTimeout ?? 10000,
    };
  }

  /**
   * Get current connection state
   */
  get connectionState(): WSConnectionState {
    return this.state;
  }

  /**
   * Get assigned client ID
   */
  get id(): string | null {
    return this.clientId;
  }

  /**
   * Connect to the WebSocket server
   */
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws && this.state === 'connected') {
        resolve();
        return;
      }

      this.setState('connecting');

      try {
        this.ws = new WebSocket(this.buildConnectUrl());
      } catch (error) {
        this.setState('disconnected');
        reject(error);
        return;
      }

      const connectionTimeout = setTimeout(() => {
        if (this.state === 'connecting') {
          this.ws?.close();
          this.setState('disconnected');
          reject(new Error('Connection timeout'));
        }
      }, this.config.connectionTimeout);

      this.ws.onopen = () => {
        clearTimeout(connectionTimeout);
        // Wait for welcome message before resolving
      };

      this.ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data as string) as WSServerMessage;
          this.handleMessage(message);

          // Resolve connect promise on welcome message
          if (message.type === 'welcome') {
            clearTimeout(connectionTimeout);
            this.reconnectAttempts = 0;
            this.setState('connected');
            this.startPingInterval();

            // Re-subscribe if we have active subscriptions
            if (
              this.subscriptions.events?.length ||
              this.subscriptions.elementIds?.length ||
              this.subscriptions.componentIds?.length
            ) {
              this.subscribe(this.subscriptions);
            }

            resolve();
          }
        } catch (error) {
          console.error('Failed to parse WebSocket message:', error);
        }
      };

      this.ws.onerror = (_event) => {
        clearTimeout(connectionTimeout);
        const error = new Error('WebSocket error');
        this.notifyError(error);
        if (this.state === 'connecting') {
          reject(error);
        }
      };

      this.ws.onclose = () => {
        clearTimeout(connectionTimeout);
        this.stopPingInterval();
        this.clientId = null;

        const wasConnected = this.state === 'connected';
        this.setState('disconnected');

        // Reject all pending requests
        for (const [_id, pending] of this.pendingRequests) {
          clearTimeout(pending.timeout);
          pending.reject(new Error('Connection closed'));
        }
        this.pendingRequests.clear();

        // Auto-reconnect
        if (
          wasConnected &&
          this.config.autoReconnect &&
          (this.config.maxReconnectAttempts === 0 ||
            this.reconnectAttempts < this.config.maxReconnectAttempts)
        ) {
          this.scheduleReconnect();
        }
      };
    });
  }

  /**
   * Re-arm and immediately re-establish the connection.
   *
   * Unlike the `onclose` auto-reconnect path — which is gated on a socket
   * having reached the `connected` state at least once (`wasConnected`) and on
   * not having exhausted `maxReconnectAttempts` — this is an additive,
   * externally-triggered re-arm. It is intended to be called on navigation
   * (e.g. a 307 redirect that kills the WS handshake before it ever reaches
   * `connected`), where the standard auto-reconnect would never fire.
   *
   * Behaviour:
   *  - Clears any pending reconnect timer.
   *  - Resets the reconnect attempt counter (fresh budget).
   *  - If already `connected` or `connecting`, this is a no-op (no double
   *    sockets). Otherwise it initiates a fresh `connect()`.
   *
   * Safe to call repeatedly / idempotent.
   */
  reconnectNow(): void {
    // Clear any pending scheduled reconnect so we don't end up with two
    // in-flight connection attempts.
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Fresh reconnect budget — a navigation is a legitimate reason to retry
    // from scratch even if a prior burst exhausted maxReconnectAttempts.
    this.reconnectAttempts = 0;

    // Already live or mid-handshake — nothing to do. This is what makes the
    // method idempotent: repeated calls while connecting/connected no-op.
    if (this.state === 'connected' || this.state === 'connecting') {
      return;
    }

    // From 'disconnected' or 'reconnecting' — start a fresh connection.
    this.connect().catch(() => {
      // Connection failure here re-enters the standard onclose handling; if the
      // socket reaches 'connected' and later drops, the wasConnected-gated
      // auto-reconnect takes over from this point.
    });
  }

  /**
   * Disconnect from the server
   */
  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPingInterval();

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.setState('disconnected');
  }

  /**
   * Subscribe to events
   */
  async subscribe(options: WSSubscriptionOptions): Promise<BridgeEventType[]> {
    this.subscriptions = { ...this.subscriptions, ...options };

    const response = await this.sendRequest<{ events: BridgeEventType[] }>({
      id: generateId(),
      type: 'subscribe',
      timestamp: Date.now(),
      payload: options,
    });

    return response.events;
  }

  /**
   * Unsubscribe from events
   */
  async unsubscribe(events?: BridgeEventType[]): Promise<BridgeEventType[]> {
    if (events) {
      this.subscriptions.events = this.subscriptions.events?.filter((e) => !events.includes(e));
    } else {
      this.subscriptions = {};
    }

    const response = await this.sendRequest<{ events: BridgeEventType[] }>({
      id: generateId(),
      type: 'unsubscribe',
      timestamp: Date.now(),
      payload: { events },
    });

    return response.events;
  }

  /**
   * Find elements
   */
  async find(options?: {
    interactiveOnly?: boolean;
    includeState?: boolean;
    selector?: string;
  }): Promise<BridgeSnapshot['elements']> {
    const response = await this.sendRequest<{ elements: BridgeSnapshot['elements'] }>({
      id: generateId(),
      type: 'find',
      timestamp: Date.now(),
      payload: options,
    });

    return response.elements;
  }

  /**
   * Discover elements
   * @deprecated Use find() instead
   */
  async discover(options?: {
    interactiveOnly?: boolean;
    includeState?: boolean;
    selector?: string;
  }): Promise<BridgeSnapshot['elements']> {
    return this.find(options);
  }

  /**
   * Get element details
   */
  async getElement(
    elementId: string,
    includeState = true
  ): Promise<BridgeSnapshot['elements'][0] | null> {
    const response = await this.sendRequest<{ element: BridgeSnapshot['elements'][0] | null }>({
      id: generateId(),
      type: 'getElement',
      timestamp: Date.now(),
      payload: { elementId, includeState },
    });

    return response.element;
  }

  /**
   * Get full snapshot
   */
  async getSnapshot(): Promise<BridgeSnapshot> {
    const response = await this.sendRequest<BridgeSnapshot>({
      id: generateId(),
      type: 'getSnapshot',
      timestamp: Date.now(),
    });

    return response;
  }

  /**
   * Execute action on an element
   */
  async executeAction(elementId: string, action: ActionRequest): Promise<ActionResponse> {
    const response = await this.sendRequest<ActionResponse>({
      id: generateId(),
      type: 'executeAction',
      timestamp: Date.now(),
      payload: { elementId, action },
    });

    return response;
  }

  /**
   * Execute component action
   */
  async executeComponentAction(
    componentId: string,
    action: string,
    params?: Record<string, unknown>,
    /**
     * Abandon the action after this many milliseconds. The wire-reachable half
     * of cancellation — an `AbortSignal` cannot cross a WebSocket. See
     * `ComponentActionRequest.timeoutMs`.
     */
    timeoutMs?: number,
    /**
     * Every other `ComponentActionRequest` field (`verifyEffect`, the
     * effect-verification override; `requestId`, echoed back; `timeoutMs`).
     * The bag goes on the wire whole, so a request field added later is sent
     * with no edit here. A positional `timeoutMs` wins over the bag's.
     */
    options?: Omit<ComponentActionRequest, 'action' | 'params'>
  ): Promise<ActionResponse> {
    const response = await this.sendRequest<ActionResponse>({
      id: generateId(),
      type: 'executeComponentAction',
      timestamp: Date.now(),
      payload: {
        ...options,
        componentId,
        action,
        params,
        timeoutMs: timeoutMs ?? options?.timeoutMs,
      },
    });

    return response;
  }

  /**
   * Execute a workflow and wait for its FINAL verdict, with optional progress
   * streaming. Resolves with the run only when its `outcome` is `passed`; a
   * failed, unknown or timed-out run rejects with a
   * {@link UIBridgeRequestError} whose `data` is the run and `runId` its id.
   * `options.timeoutMs` is how long the server waits for the verdict (its own
   * default, 25 s, when omitted); the client waits that long plus 5 s.
   */
  async executeWorkflow(
    workflowId: string,
    params?: Record<string, unknown>,
    onProgress?: (progress: {
      currentStep: number;
      totalSteps: number;
      step: { id: string; status: string };
    }) => void,
    options?: { timeoutMs?: number }
  ): Promise<WorkflowRunResponse> {
    const id = generateId();

    // Set up progress listener if provided
    const progressHandler: ((message: WSServerMessage) => void) | undefined = onProgress
      ? (message: WSServerMessage) => {
          if (message.type === 'workflowProgress' && message.requestId === id) {
            onProgress({
              currentStep: message.payload.currentStep,
              totalSteps: message.payload.totalSteps,
              step: {
                id: message.payload.step.id,
                status: message.payload.step.status,
              },
            });
          }
        }
      : undefined;

    const timeoutMs = options?.timeoutMs;
    const wait =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? timeoutMs
        : DEFAULT_WORKFLOW_WAIT_MS;
    let response: WorkflowRunResponse;
    try {
      response = await this.sendRequest<WorkflowRunResponse>(
        {
          id,
          type: 'executeWorkflow',
          timestamp: Date.now(),
          payload: {
            workflowId,
            params,
            streamProgress: !!onProgress,
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          },
        },
        progressHandler,
        wait + WORKFLOW_ANSWER_GRACE_MS
      );
    } catch (error) {
      // The client gave up (or the request failed) without the run in hand:
      // name the run the server announced, if it announced one.
      // Any error that does not already name its run gets the announced one —
      // a `UIBridgeRequestError` with no `runId` (an error frame) included.
      const runId = this.startedRuns.get(id);
      if (runId && !(error instanceof UIBridgeRequestError && error.runId)) {
        const data =
          error instanceof UIBridgeRequestError && typeof error.data === 'object' && error.data
            ? { ...error.data, runId, workflowId }
            : { runId, workflowId };
        throw new UIBridgeRequestError(
          `${error instanceof Error ? error.message : String(error)} [run ${runId}]`,
          data
        );
      }
      throw error;
    } finally {
      this.startedRuns.delete(id);
    }

    // Only a run whose outcome passed resolves. A server that predates the
    // verdict wait answers the START (`success: true`) — that is not a pass.
    if (response?.outcome !== 'passed') {
      const outcome = typeof response?.outcome === 'string' ? response.outcome : 'missing';
      throw new UIBridgeRequestError(`workflow outcome ${outcome}`, response);
    }
    return response;
  }

  /**
   * Add connection state listener
   */
  onConnectionChange(listener: (state: WSConnectionState) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  /**
   * Add event listener
   */
  onEvent(eventType: BridgeEventType | '*', listener: (event: BridgeEvent) => void): () => void {
    if (!this.eventListeners.has(eventType)) {
      this.eventListeners.set(eventType, new Set());
    }
    this.eventListeners.get(eventType)!.add(listener);
    return () => this.eventListeners.get(eventType)?.delete(listener);
  }

  /**
   * Add error listener
   */
  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  // Private methods

  /**
   * Build the connect URL, appending `?tabId=` when a stable tabId is
   * configured so the server resumes this tab's identity across reconnects.
   * Manual query-append (rather than `new URL`) keeps it robust for `ws://` /
   * `wss://` schemes across runtimes.
   */
  private buildConnectUrl(): string {
    const base = this.config.url;
    const tabId = this.config.tabId;
    if (!tabId) return base;
    if (/[?&]tabId=/.test(base)) return base; // already present
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}tabId=${encodeURIComponent(tabId)}`;
  }

  private setState(state: WSConnectionState): void {
    this.state = state;
    for (const listener of this.connectionListeners) {
      try {
        listener(state);
      } catch (error) {
        console.error('Connection listener error:', error);
      }
    }
  }

  private handleMessage(message: WSServerMessage): void {
    switch (message.type) {
      case 'welcome':
        this.clientId = message.payload.clientId;
        break;

      case 'pong':
        // Ping/pong handled automatically
        break;

      case 'subscribed':
      case 'unsubscribed':
        // Handled by request/response
        break;

      case 'event':
        this.notifyEvent(message.payload);
        break;

      case 'response':
        this.handleResponse(message);
        break;

      case 'error':
        if (message.requestId) {
          this.handleResponse({
            ...message,
            type: 'response',
            requestId: message.requestId,
            payload: {
              success: false,
              error: message.payload.message,
            },
          });
        } else {
          this.notifyError(new Error(message.payload.message));
        }
        break;

      case 'workflowProgress':
        // Handled by progress callback in executeWorkflow
        break;

      case 'workflowStarted': {
        // Remembered so an `executeWorkflow` that times out or errors still
        // names its run — only for a request still pending, and only a
        // string id (a late or malformed announcement is dropped).
        const runId: unknown = message.payload?.runId;
        if (this.pendingRequests.has(message.requestId) && typeof runId === 'string' && runId) {
          this.startedRuns.set(message.requestId, runId);
        }
        break;
      }
    }
  }

  private handleResponse(message: WSServerMessage & { requestId: string }): void {
    const pending = this.pendingRequests.get(message.requestId);
    if (!pending) return;

    clearTimeout(pending.timeout);
    this.pendingRequests.delete(message.requestId);

    if (message.type === 'response') {
      if (message.payload.success) {
        pending.resolve(message.payload.data);
      } else {
        pending.reject(
          new UIBridgeRequestError(message.payload.error || 'Request failed', message.payload.data)
        );
      }
    }
  }

  private notifyEvent(event: BridgeEvent): void {
    // Notify specific type listeners
    const typeListeners = this.eventListeners.get(event.type);
    if (typeListeners) {
      for (const listener of typeListeners) {
        try {
          listener(event);
        } catch (error) {
          console.error('Event listener error:', error);
        }
      }
    }

    // Notify wildcard listeners
    const wildcardListeners = this.eventListeners.get('*');
    if (wildcardListeners) {
      for (const listener of wildcardListeners) {
        try {
          listener(event);
        } catch (error) {
          console.error('Event listener error:', error);
        }
      }
    }
  }

  private notifyError(error: Error): void {
    for (const listener of this.errorListeners) {
      try {
        listener(error);
      } catch (e) {
        console.error('Error listener error:', e);
      }
    }
  }

  /**
   * Send a fire-and-forget event (no response expected).
   * Used for push-based change observation to stream DOM changes to the server.
   */
  sendEvent(message: WSClientMessage): void {
    if (!this.ws || this.state !== 'connected') return;
    try {
      this.ws.send(JSON.stringify(message));
    } catch {
      // Fire-and-forget — connection may have closed
    }
  }

  private sendRequest<T>(
    message: WSClientMessage,
    progressHandler?: (message: WSServerMessage) => void,
    timeoutMs = 30000
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.state !== 'connected') {
        reject(new Error('Not connected'));
        return;
      }

      const timeout = setTimeout(
        () => {
          this.pendingRequests.delete(message.id);
          reject(new Error('Request timeout'));
        },
        Math.min(Math.max(Number.isFinite(timeoutMs) ? timeoutMs : MAX_TIMER_MS, 0), MAX_TIMER_MS)
      );

      this.pendingRequests.set(message.id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timeout,
      });

      // Handle progress messages during workflow execution
      if (progressHandler && this.ws) {
        const originalHandler = this.ws.onmessage;
        const wsRef = this.ws;
        const wrappedHandler = (event: MessageEvent) => {
          try {
            const msg = JSON.parse(event.data as string) as WSServerMessage;
            if (msg.type === 'workflowProgress') {
              progressHandler(msg);
            }
          } catch {
            // Ignore parse errors for progress
          }
          // Call original handler
          if (originalHandler) {
            originalHandler.call(wsRef, event);
          }
        };
        this.ws.onmessage = wrappedHandler;
      }

      this.ws.send(JSON.stringify(message));
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;

    this.setState('reconnecting');
    this.reconnectAttempts++;

    const delay = Math.min(
      this.config.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1),
      30000
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        // Will auto-retry if configured
      });
    }, delay);
  }

  private startPingInterval(): void {
    if (this.config.pingInterval <= 0) return;

    this.pingTimer = setInterval(() => {
      if (this.ws && this.state === 'connected') {
        this.ws.send(
          JSON.stringify({
            id: generateId(),
            type: 'ping',
            timestamp: Date.now(),
          })
        );
      }
    }, this.config.pingInterval);
  }

  private stopPingInterval(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}

/**
 * Create a WebSocket client instance
 */
export function createWSClient(config: WSClientConfig): UIBridgeWSClient {
  return new UIBridgeWSClient(config);
}

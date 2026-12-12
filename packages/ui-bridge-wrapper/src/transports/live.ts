/**
 * LiveSessionTransport
 *
 * Connects to the qontinui runner's wrapper-session WebSocket endpoint,
 * registers as a wrapper instance, and translates incoming `command`
 * frames into local handler invocations. Responses flow back as
 * `response` frames matched by `commandId`.
 *
 * Frame shapes match the Phase 1 runner protocol:
 *
 *   client -> server:
 *     { "type": "register", "transport": "websocket",
 *       "appId", "appName", "appType",
 *       "framework"?, "version"?, "capabilities"?,
 *       "origin"?, "pageUrl"? }
 *     { "type": "response", "commandId", "success", "result"?, "error"? }
 *
 *   server -> client:
 *     { "type": "registered", "appId", "connId", "acceptedAt" }
 *     { "type": "command", "commandId", "action", "payload"? }
 *
 * The transport also exposes `dispatch` for direct, self-issued commands —
 * useful in tests and in wrappers that want to invoke their own actions
 * without round-tripping through the runner.
 */

import { BaseTransport } from '../base-transport.js';
import { HandlerRegistry } from '../handler-registry.js';
import type { TransportConfig, WrapperTransportKind } from '../types.js';
import { WrapperTransportError } from '../types.js';
import { registerScreenshotCapture, SCREENSHOT_CAPABILITY } from '../screenshot-capture.js';
import type { FramePage } from '../frame-page.js';

/** Options extracted from `TransportConfig.options` for the live transport. */
export interface LiveTransportOptions {
  /** Max time to wait for the server ack after `register`. Defaults to 10 000 ms. */
  handshakeTimeoutMs?: number;
  /** Bearer token for the `Authorization` header on the WebSocket upgrade. */
  authToken?: string;
  /**
   * App-type identifier — required by the runner's `RegisterFrame` schema
   * (`mcp/ws_relay.rs`). Common values: `"web"`, `"mobile"`, `"native"`,
   * `"extension"`, `"wrapper"`. Defaults to `"wrapper"` when not provided.
   */
  appType?: string;
  /** UI framework hint forwarded to `app_registry` (e.g. `"react"`, `"vue"`). */
  framework?: string;
  /** Wrapper version forwarded to `app_registry`. */
  version?: string;
  /**
   * Capability strings forwarded to `app_registry`. The runner reads
   * `"screenshot"` to decide whether it may relay `getScreenshot` to this app.
   * When this process owns a page, do not list it by hand — set
   * {@link screenshotPage}, which registers the handler and advertises the
   * capability together. The one legitimate hand-listing is a caller that
   * registers its OWN `getScreenshot` handler on the registry and has no page
   * to hand over — the browser extension's live relay, which captures through
   * `chrome.tabs.captureVisibleTab` in its service worker. Such a caller must
   * list `"screenshot"` only once that registration has succeeded.
   */
  capabilities?: string[];
  /**
   * A page this process owns (a Playwright `Page` satisfies it). When set, the
   * transport registers a `getScreenshot` handler that captures it (see
   * `registerScreenshotCapture` in `screenshot-capture.ts`) and appends
   * `"screenshot"` to the register frame's `capabilities`, so the runner's
   * vision routes can frame this app over its socket. Unset: no handler, no
   * capability, and the runner refuses this app as a capture target by name.
   */
  screenshotPage?: FramePage;
  /** Origin URL forwarded to `app_registry` (informational). */
  origin?: string;
  /** Page URL forwarded to `app_registry` (informational). */
  pageUrl?: string;
}

/** Context delivered to live-session handlers. */
export interface LiveContext {
  readonly kind: 'live';
  /** commandId the runner attached to this dispatch, if any. */
  readonly commandId: string | null;
}

/**
 * Minimal WebSocket contract, intersection of browser `WebSocket` and
 * `ws.WebSocket`. Keeps the transport usable in both Node and browser
 * without pulling `ws` as a hard dep.
 */
interface MinimalWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  addEventListener(type: 'error', listener: (ev: unknown) => void): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
}

/** The WebSocket constructor shape the live transport dials with (`ws` or the global one). */
export type WebSocketCtor = new (url: string, protocols?: string | string[]) => MinimalWebSocket;

interface RegisterFrame {
  type: 'register';
  transport: 'websocket';
  appId?: string;
  /**
   * Required by the runner's `RegisterFrame` deserializer; defaults to
   * `appId` when the caller set none (or a blank one).
   */
  appName: string;
  /**
   * Required by the runner's `RegisterFrame` deserializer; defaults to
   * `"wrapper"` if the caller did not configure `options.appType`.
   */
  appType: string;
  framework?: string;
  version?: string;
  capabilities?: string[];
  origin?: string;
  pageUrl?: string;
}

interface AckFrame {
  /**
   * Two equivalent post-register acknowledgement shapes are accepted from
   * the runner: the original `{type: "ack", ok}` and the more descriptive
   * `{type: "registered", appId, connId, acceptedAt}` it actually emits
   * today. Both are treated as a successful handshake; failure is signalled
   * by either `ok: false` or a `type: "ack"` with an `error` payload.
   */
  type: 'ack' | 'registered';
  ok?: boolean;
  appId?: string;
  connId?: number;
  acceptedAt?: number;
  error?: { code?: string; message?: string };
}

interface CommandFrame {
  type: 'command';
  commandId: string;
  action: string;
  payload?: unknown;
}

interface ResponseFrame {
  type: 'response';
  commandId: string;
  success: boolean;
  result?: unknown;
  error?: { code: string; message: string; retryable?: boolean };
}

type IncomingFrame = AckFrame | CommandFrame | { type: string; [k: string]: unknown };

export class LiveSessionTransport extends BaseTransport {
  readonly kind: WrapperTransportKind = 'live';

  private readonly url: string;
  private readonly appId?: string;
  private readonly appName?: string;
  private readonly opts: LiveTransportOptions;
  private readonly wsCtor: WebSocketCtor;

  private ws: MinimalWebSocket | null = null;
  private ackResolvers: {
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(
    config: TransportConfig,
    registry?: HandlerRegistry,
    injected?: { webSocketCtor?: WebSocketCtor }
  ) {
    super(registry);
    if (!config.runnerUrl) {
      throw new WrapperTransportError('INVALID_CONFIG', `Transport kind 'live' requires runnerUrl`);
    }
    // The runner's RegisterFrame requires a non-blank appId and appName
    // (qontinui-runner src-tauri/src/mcp/ws_relay.rs): a frame missing either
    // is refused and the socket closed before the ack. Refuse here, where the
    // caller can see why, rather than as DISCONNECTED "WebSocket closed before ack".
    if (!config.appId?.trim()) {
      throw new WrapperTransportError(
        'INVALID_CONFIG',
        `Transport kind 'live' requires a non-blank appId (the runner refuses a register frame without one)`
      );
    }
    this.url = config.runnerUrl;
    this.appId = config.appId;
    this.appName = config.appName;
    this.opts = (config.options ?? {}) as LiveTransportOptions;
    const page = this.opts.screenshotPage;
    if (page !== undefined) {
      if (
        page === null ||
        typeof page.screenshot !== 'function' ||
        typeof page.evaluate !== 'function'
      ) {
        throw new WrapperTransportError(
          'INVALID_CONFIG',
          `options.screenshotPage must expose screenshot() and evaluate() (a Playwright Page does)`
        );
      }
      registerScreenshotCapture(this.registry, page);
    }
    const fromInjection = injected?.webSocketCtor;
    // Prefer the browser's global WebSocket if present; allow the caller
    // to inject a Node-side `ws` implementation.
    const fromGlobal =
      typeof (globalThis as { WebSocket?: WebSocketCtor }).WebSocket === 'function'
        ? ((globalThis as { WebSocket?: WebSocketCtor }).WebSocket as WebSocketCtor)
        : undefined;
    const resolved = fromInjection ?? fromGlobal;
    if (!resolved) {
      throw new WrapperTransportError(
        'NO_WEBSOCKET',
        `No WebSocket constructor available. Provide one via the second constructor arg or run in an environment with global WebSocket.`
      );
    }
    this.wsCtor = resolved;
  }

  protected async onReady(): Promise<void> {
    const ws = new this.wsCtor(this.url);
    this.ws = ws;

    ws.addEventListener('message', (ev) => this.handleMessage(ev.data));
    ws.addEventListener('close', () => this.handleClose());
    ws.addEventListener('error', (ev) => this.handleError(ev));

    // Wait for `open`, then send `register` and wait for `ack` (or timeout).
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        try {
          const frame: RegisterFrame = {
            type: 'register',
            transport: 'websocket',
            appId: this.appId,
            // appName defaults to appId: the runner requires a non-blank one.
            appName: this.appName?.trim() || this.appId!,
            appType: this.opts.appType ?? 'wrapper',
          };
          if (this.opts.framework !== undefined) frame.framework = this.opts.framework;
          if (this.opts.version !== undefined) frame.version = this.opts.version;
          const capabilities = this.advertisedCapabilities();
          if (capabilities !== undefined) frame.capabilities = capabilities;
          if (this.opts.origin !== undefined) frame.origin = this.opts.origin;
          if (this.opts.pageUrl !== undefined) frame.pageUrl = this.opts.pageUrl;
          ws.send(JSON.stringify(frame));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const timeoutMs = this.opts.handshakeTimeoutMs ?? 10_000;
        const timer = setTimeout(() => {
          this.ackResolvers = null;
          reject(
            new WrapperTransportError(
              'HANDSHAKE_TIMEOUT',
              `Did not receive register ack within ${timeoutMs}ms`
            )
          );
        }, timeoutMs);
        this.ackResolvers = { resolve, reject, timer };
      };
      ws.addEventListener('open', onOpen);
    });
  }

  protected async onClose(): Promise<void> {
    const ws = this.ws;
    this.ws = null;
    if (this.ackResolvers) {
      clearTimeout(this.ackResolvers.timer);
      this.ackResolvers.reject(
        new WrapperTransportError('TRANSPORT_CLOSED', 'Transport closed during handshake')
      );
      this.ackResolvers = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore — best-effort teardown
      }
    }
  }

  /**
   * The register frame's `capabilities`: the caller's list, plus
   * `"screenshot"` exactly when this transport registered the handler for it.
   * `undefined` (field omitted) when there is nothing to advertise.
   */
  private advertisedCapabilities(): string[] | undefined {
    const declared = this.opts.capabilities;
    if (this.opts.screenshotPage === undefined) return declared;
    const list = [...(declared ?? [])];
    if (!list.includes(SCREENSHOT_CAPABILITY)) list.push(SCREENSHOT_CAPABILITY);
    return list;
  }

  protected async buildContext(): Promise<LiveContext> {
    return { kind: 'live', commandId: null };
  }

  private handleMessage(data: unknown): void {
    let frame: IncomingFrame;
    try {
      const text = typeof data === 'string' ? data : String(data);
      frame = JSON.parse(text) as IncomingFrame;
    } catch {
      return;
    }

    switch (frame.type) {
      case 'ack':
      case 'registered': {
        const f = frame as AckFrame;
        if (!this.ackResolvers) return;
        clearTimeout(this.ackResolvers.timer);
        if (f.ok === false) {
          const err = new WrapperTransportError(
            f.error?.code ?? 'REGISTER_FAILED',
            f.error?.message ?? 'Runner refused registration'
          );
          this.ackResolvers.reject(err);
        } else {
          this.ackResolvers.resolve();
        }
        this.ackResolvers = null;
        return;
      }
      case 'command': {
        const f = frame as CommandFrame;
        void this.handleCommand(f);
        return;
      }
      default:
        return; // ignore unknown frames
    }
  }

  private async handleCommand(frame: CommandFrame): Promise<void> {
    const ctx: LiveContext = { kind: 'live', commandId: frame.commandId };
    let response: ResponseFrame;
    try {
      const result = await this.registry.dispatch(frame.action, frame.payload, ctx);
      response = {
        type: 'response',
        commandId: frame.commandId,
        success: true,
        result,
      };
    } catch (err) {
      const code = err instanceof WrapperTransportError ? err.code : 'HANDLER_ERROR';
      const retryable = err instanceof WrapperTransportError ? err.retryable : false;
      const message = err instanceof Error ? err.message : String(err);
      response = {
        type: 'response',
        commandId: frame.commandId,
        success: false,
        error: { code, message, retryable },
      };
    }
    try {
      this.ws?.send(JSON.stringify(response));
    } catch {
      // socket died mid-response; nothing to be done.
    }
  }

  private handleClose(): void {
    if (this._status === 'closed') return;
    this.setStatus('closed');
    if (this.ackResolvers) {
      clearTimeout(this.ackResolvers.timer);
      this.ackResolvers.reject(
        new WrapperTransportError('DISCONNECTED', 'WebSocket closed before ack')
      );
      this.ackResolvers = null;
    }
  }

  private handleError(ev: unknown): void {
    if (this.ackResolvers) {
      clearTimeout(this.ackResolvers.timer);
      const message = this.extractErrorMessage(ev);
      this.ackResolvers.reject(
        new WrapperTransportError('WEBSOCKET_ERROR', message, { retryable: true })
      );
      this.ackResolvers = null;
    } else {
      this.setStatus('error');
    }
  }

  private extractErrorMessage(ev: unknown): string {
    if (ev && typeof ev === 'object' && 'message' in ev) {
      const m = (ev as { message?: unknown }).message;
      if (typeof m === 'string') return m;
    }
    if (ev instanceof Error) return ev.message;
    return 'WebSocket error';
  }
}

/**
 * A fake WebSocket for `LiveSessionTransport`, typed to the transport's own
 * `webSocketCtor` contract (the overloaded `addEventListener` included), so it
 * is passed without a cast and a drift in that contract fails the typecheck.
 * The runner's side is played by `receive` (a server frame) and `emit`.
 */

/** What every listener is handed: `open` / `close` get `{ data: undefined }`. */
type SocketEvent = { data: unknown };
type SocketListener = (ev: SocketEvent) => void;
type SocketEventType = 'open' | 'close' | 'error' | 'message';

export class FakeWebSocket {
  static last: FakeWebSocket | null = null;

  /**
   * The most recently constructed socket. A call rather than a read of
   * `last`, so a test that has just set `last = null` is not narrowed to `null`.
   */
  static latest(): FakeWebSocket | null {
    return FakeWebSocket.last;
  }

  readonly sent: string[] = [];
  readyState = 0;
  private readonly listeners = new Map<string, SocketListener[]>();

  constructor(readonly url: string) {
    FakeWebSocket.last = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit('open');
    });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  addEventListener(type: 'open' | 'close', listener: () => void): void;
  addEventListener(type: 'error', listener: (ev: unknown) => void): void;
  addEventListener(type: 'message', listener: (ev: SocketEvent) => void): void;
  addEventListener(type: SocketEventType, listener: SocketListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: SocketEventType, ev: SocketEvent = { data: undefined }): void {
    for (const l of this.listeners.get(type) ?? []) l(ev);
  }

  /** Deliver a server frame. */
  receive(frame: unknown): void {
    this.emit('message', { data: JSON.stringify(frame) });
  }
}

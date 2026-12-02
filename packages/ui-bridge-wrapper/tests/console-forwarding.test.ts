/**
 * The wrapper's browser-console forwarder: redacted, stderr only.
 *
 * A fake BrowserContext records its listeners so the test can fire `console`
 * and `weberror` events the way Playwright would (the pattern
 * `ui-bridge-headless`'s `launcher.console.test.ts` uses for a page).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { installRedactedConsoleForwarder } from '../src/console-redaction.js';

type Handler = (arg: unknown) => void;

// A literal, test-only JWT-shaped string (not a real credential).
const JWT =
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJzdWIiOiJ1c2VyLTEyMyIsImV4cCI6MTk5OTk5OTk5OX0.' +
  'c2lnbmF0dXJlLXNpZ25hdHVyZQ';
const LEAK = /eyJ[A-Za-z0-9_-]{20,}/;

function makeFakeContext() {
  const handlers = new Map<string, Handler[]>();
  const context = {
    on: vi.fn((event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return context;
    }),
  };
  const emit = (event: string, arg: unknown): void => {
    for (const handler of handlers.get(event) ?? []) handler(arg);
  };
  return { context, emit };
}

const consoleMessage = (type: string, text: string, url = '') => ({
  type: () => type,
  text: () => text,
  location: () => ({ url }),
});

let out: string[];
let err: string[];

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('installRedactedConsoleForwarder', () => {
  it('writes one redacted stderr line for a console error and nothing to stdout', () => {
    const { context, emit } = makeFakeContext();
    installRedactedConsoleForwarder(context as never);
    emit(
      'console',
      consoleMessage(
        'error',
        `WebSocket connection to 'wss://api.example/ws?token=${JWT}&active_tenant=t1' failed`,
        `https://app.example/page.js?token=${JWT}`
      )
    );
    expect(out).toEqual([]);
    expect(err).toEqual([
      "[browser.error] WebSocket connection to 'wss://api.example/ws?token=<redacted>&active_tenant=t1' failed @ https://app.example/page.js?token=<redacted>\n",
    ]);
  });

  it('forwards every console type to stderr, never stdout', () => {
    const { context, emit } = makeFakeContext();
    installRedactedConsoleForwarder(context as never);
    for (const type of ['log', 'debug', 'info', 'warning', 'error']) {
      emit('console', consoleMessage(type, `hello ${type}`));
    }
    expect(out).toEqual([]);
    expect(err).toEqual([
      '[browser.log] hello log\n',
      '[browser.debug] hello debug\n',
      '[browser.info] hello info\n',
      '[browser.warning] hello warning\n',
      '[browser.error] hello error\n',
    ]);
  });

  it('redacts an uncaught page error', () => {
    const { context, emit } = makeFakeContext();
    installRedactedConsoleForwarder(context as never);
    emit('weberror', {
      error: () => new Error(`fetch https://x.example/?code=abc failed (${JWT})`),
    });
    expect(out).toEqual([]);
    expect(err).toEqual([
      '[browser.pageerror] fetch https://x.example/?code=<redacted> failed (<redacted>)\n',
    ]);
    expect(err.join('')).not.toMatch(LEAK);
  });
});

/**
 * An element action's `waitOptions` through the HTTP route every production
 * caller reaches it by: `POST /control/element/:id/action` (the route table's
 * `executeElementAction` entry) served by `createExpressApp` over the REAL
 * handlers (`createHandlers` with a real registry and executor), not by
 * calling `handlers.executeElementAction` directly.
 *
 * - The wire cap (`MAX_ACTION_WAIT_TIMEOUT_MS`) is enforced at this door: a
 *   29001 ms timeout is refused as a `waitOptions` validation error.
 * - A disabled button that enables after ~100 ms is waited for and clicked,
 *   and the answer reports how long it waited.
 *
 * Real timers throughout: the request crosses a real socket.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createExpressApp } from './express';
import { createHandlers, type RegistryLike } from './handlers';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';

let server: Server | undefined;
let port: number;
let servedHandlers: ReturnType<typeof createHandlers> | undefined;
let button: HTMLButtonElement;
let clicks: number;
const realElementFromPoint = document.elementFromPoint;

beforeEach(async () => {
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 720, configurable: true });

  button = document.createElement('button');
  button.textContent = 'Save';
  button.getBoundingClientRect = () =>
    ({
      x: 100,
      y: 100,
      width: 80,
      height: 24,
      top: 100,
      left: 100,
      right: 180,
      bottom: 124,
      toJSON: () => ({}),
    }) as DOMRect;
  clicks = 0;
  button.addEventListener('click', () => clicks++);
  document.body.appendChild(button);
  // jsdom does no layout: the button is what sits at its own points.
  document.elementFromPoint = ((x: number, y: number) =>
    x >= 100 && x < 180 && y >= 100 && y < 124 ? button : null) as typeof document.elementFromPoint;

  const registry = new UIBridgeRegistry();
  registry.registerElement('save', button, { type: 'button' });
  const handlers = createHandlers(
    registry as unknown as RegistryLike,
    new DefaultActionExecutor(registry) as never
  );

  servedHandlers = handlers;
});

/** Serve the real handlers through `createExpressApp` on a loopback port, once per test. */
async function serveRoute(): Promise<number> {
  if (!server) {
    server = createServer(createExpressApp(servedHandlers!) as Parameters<typeof createServer>[1]);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  }
  return port;
}

afterEach(async () => {
  document.elementFromPoint = realElementFromPoint;
  if (server) {
    const closed = new Promise<void>((resolve) => server!.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }
  server = undefined;
  servedHandlers = undefined;
});

/** POST an action request for `save` through the route; the parsed JSON envelope. */
async function postAction(body: Record<string, unknown>): Promise<{
  status: number;
  json: {
    success: boolean;
    error?: string;
    data?: {
      success: boolean;
      error?: string;
      waitDurationMs?: number;
      failureDetails?: { errorCode?: string; context?: Record<string, unknown> };
    };
  };
}> {
  const routePort = await serveRoute();
  const response = await fetch(
    `http://127.0.0.1:${routePort}/ui-bridge/control/element/save/action`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  return { status: response.status, json: await response.json() };
}

describe('element action waitOptions through the HTTP route', () => {
  it('refuses a waitOptions timeout over the cap through the HTTP route', async () => {
    const { json } = await postAction({
      action: 'click',
      waitOptions: { visible: true, timeout: 29001 },
    });

    expect(json.success).toBe(false);
    expect(json.data?.success).toBe(false);
    expect(json.data?.error).toBe('waitOptions.timeout must be at most 29000 ms');
    expect(json.data?.failureDetails?.errorCode).toBe('UB-VALIDATION-ERROR');
    expect(json.data?.failureDetails?.context).toEqual({ field: 'waitOptions' });
    expect(clicks).toBe(0);
  });

  it('waits for a disabled element to enable through the HTTP route', async () => {
    // Enabled 100 ms after the action first reads `disabled`, so the handler's
    // settle before the action, real time on this route, is not counted.
    let disabled = true;
    let enable: ReturnType<typeof setTimeout> | undefined;
    Object.defineProperty(button, 'disabled', {
      configurable: true,
      get: () => {
        enable ??= setTimeout(() => {
          disabled = false;
        }, 100);
        return disabled;
      },
    });

    try {
      const { json } = await postAction({
        action: 'click',
        waitOptions: { enabled: true, timeout: 2000, interval: 20 },
      });

      expect(json.success, json.error ?? json.data?.error).toBe(true);
      expect(json.data?.success).toBe(true);
      expect(json.data?.waitDurationMs).toBeGreaterThanOrEqual(80);
      expect(json.data?.waitDurationMs).toBeLessThan(2000);
      expect(clicks).toBe(1);
    } finally {
      clearTimeout(enable);
    }
  });
});

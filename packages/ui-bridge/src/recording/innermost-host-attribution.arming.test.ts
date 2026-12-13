/**
 * A recorded canvas click is attributed to the entity a point resolver names
 * only when that entity's row is registered on the innermost geometry host
 * holding the resolver's host (plan 2026-12-13-game-bridge-followups-residue,
 * Phase 8, D5). Entered as an app enters each recorder: passive capture
 * (`startPassiveCapture`, which `useCommandRelay` mounts), and a recording
 * session over `UIBridgeWSHandler`'s `recording:start` / `recording:stop`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { UIBridgeWSHandler, type WebSocketLike } from '../server/websocket-handler';
import { startPassiveCapture } from './passive-capture';
import type { RecordingSessionResult } from './types';

/** A canvas at (10, 20), 800 x 600, in the document. */
function canvasAt(): HTMLCanvasElement {
  const el = document.createElement('canvas');
  el.getBoundingClientRect = () => new DOMRect(10, 20, 800, 600);
  document.body.append(el);
  return el;
}

/** A geometry row drawn in `host` (a reader, and no node of its own). */
function entity(registry: UIBridgeRegistry, id: string, host: HTMLElement): void {
  registry.registerElement(id, host, {
    geometry: () => ({
      rect: { x: 100, y: 50, width: 40, height: 30 },
      visible: true,
      inViewport: true,
    }),
  });
}

const clickAt = (el: HTMLElement, clientX: number, clientY: number) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY }));

/**
 * Nested hosts with geometry rows on both: a canvas registered as the DOM row
 * `scene-host` and drawing `scene:city:plot-3`, inside an outer host drawing
 * `scene:outer:ground`. The canvas's resolver names the outer host's entity.
 */
function nestedHosts(registry: UIBridgeRegistry): HTMLCanvasElement {
  const outer = document.createElement('div');
  document.body.append(outer);
  const canvas = canvasAt();
  outer.append(canvas);
  registry.registerElement('scene-host', canvas);
  entity(registry, 'scene:city:plot-3', canvas);
  entity(registry, 'scene:outer:ground', outer);
  registry.registerPointResolver(canvas, () => 'scene:outer:ground');
  return canvas;
}

/**
 * A scene hosted on a wrapper at (5, 6): its entity row on the wrapper (also
 * the DOM row `wrapper-row`), its resolver on a canvas inside that carries no
 * row of its own.
 */
function wrapperHosted(registry: UIBridgeRegistry): HTMLCanvasElement {
  const wrapper = document.createElement('div');
  wrapper.getBoundingClientRect = () => new DOMRect(5, 6, 900, 700);
  document.body.append(wrapper);
  const canvas = canvasAt();
  wrapper.append(canvas);
  registry.registerElement('wrapper-row', wrapper);
  entity(registry, 'scene:wrapped:plot-3', wrapper);
  registry.registerPointResolver(canvas, () => 'scene:wrapped:plot-3');
  return canvas;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('passive capture relays a canvas click within its innermost geometry host', () => {
  /** Run `act` under passive capture and answer each relayed body's `targetElementId`. */
  async function relayedTargets(registry: UIBridgeRegistry, act: () => void) {
    const relayed: Array<{ targetElementId?: string }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      relayed.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ recorded: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const handle = startPassiveCapture({
      registry,
      runnerUrl: 'http://127.0.0.1:9876',
      appId: 'localhost:3001',
      tabId: 'tab-1',
      admission: () => 'admitted',
      // jsdom marks every scripted event untrusted; this click stands in for a human's.
      isHumanEvent: () => true,
      fetchImpl,
      warn: () => {},
    });
    try {
      act();
      await vi.advanceTimersByTimeAsync(1000);
    } finally {
      handle.stop();
    }
    return relayed.map((body) => body.targetElementId);
  }

  it("relays a click on a canvas with rows of its own as the canvas, not as the outer host's entity its resolver names", async () => {
    vi.useFakeTimers();
    const registry = new UIBridgeRegistry();
    const canvas = nestedHosts(registry);

    expect(await relayedTargets(registry, () => clickAt(canvas, 130, 85))).toEqual(['scene-host']);
  });

  it("control: relays a click on a row-less canvas inside a wrapper host as the wrapper's entity its resolver names", async () => {
    vi.useFakeTimers();
    const registry = new UIBridgeRegistry();
    const canvas = wrapperHosted(registry);

    expect(await relayedTargets(registry, () => clickAt(canvas, 130, 85))).toEqual([
      'scene:wrapped:plot-3',
    ]);
  });
});

describe('a recording session over the WebSocket attributes a canvas click within its innermost geometry host', () => {
  /** A WebSocket stand-in that keeps every frame the handler sends. */
  function fakeWs(): WebSocketLike & { sent: string[] } {
    const sent: string[] = [];
    return {
      sent,
      readyState: 1,
      send(data: string) {
        sent.push(data);
      },
      close() {},
      onmessage: null,
      onclose: null,
      onerror: null,
    };
  }

  /** Send one request frame and return the payload of the `response` frame answering it. */
  async function ask<T>(
    ws: WebSocketLike & { sent: string[] },
    id: string,
    type: string
  ): Promise<{ success: boolean; data?: T }> {
    const before = ws.sent.length;
    ws.onmessage?.({ data: JSON.stringify({ id, type, timestamp: Date.now() }) });
    await vi.advanceTimersByTimeAsync(0);
    const reply = ws.sent
      .slice(before)
      .map((raw) => JSON.parse(raw))
      .find((m) => m.type === 'response' && m.requestId === id);
    expect(reply, `no response to ${type}`).toBeDefined();
    return reply.payload;
  }

  /**
   * Start a recording over the WebSocket, run `act`, stop after the settle
   * window, and answer each recorded interaction's target and point.
   */
  async function recordedOverTheSocket(registry: UIBridgeRegistry, act: () => void) {
    const handler = new UIBridgeWSHandler({}, { log: () => {}, recording: { registry } });
    const ws = fakeWs();
    handler.handleConnection(ws);
    expect((await ask(ws, 'start', 'recording:start')).success).toBe(true);
    act();
    await vi.advanceTimersByTimeAsync(1000);
    const stopped = await ask<RecordingSessionResult>(ws, 'stop', 'recording:stop');
    expect(stopped.success).toBe(true);
    return (stopped.data?.interactions ?? []).map((i) => ({
      targetElementId: i.targetElementId,
      ...(i.point ? { point: i.point } : {}),
    }));
  }

  it("records a click on a canvas with rows of its own as the canvas, not as the outer host's entity its resolver names", async () => {
    vi.useFakeTimers();
    const registry = new UIBridgeRegistry();
    const canvas = nestedHosts(registry);

    expect(await recordedOverTheSocket(registry, () => clickAt(canvas, 130, 85))).toEqual([
      { targetElementId: 'scene-host' },
    ]);
  });

  it("control: records a click on a row-less canvas inside a wrapper host as the wrapper's entity its resolver names, with the point from the wrapper", async () => {
    vi.useFakeTimers();
    const registry = new UIBridgeRegistry();
    const canvas = wrapperHosted(registry);

    expect(await recordedOverTheSocket(registry, () => clickAt(canvas, 130, 85))).toEqual([
      { targetElementId: 'scene:wrapped:plot-3', point: { x: 125, y: 79 } },
    ]);
  });
});

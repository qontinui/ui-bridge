/**
 * The DIRECT transport wires the declared-state registry into the change
 * tracker, so `expectStates` is answered end to end through `createHandlers`
 * (the producer behind `POST /ai/execute-with-diff`), and the timeline is on
 * without being asked for.
 */

import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { createHandlers } from './handlers';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import type { ActionDiffResult } from '../ai';
import { readField } from './__fixtures__/read-field';
import { aiExecuteRequest } from './__fixtures__/handlers-ai-execute';

beforeAll(() => {
  if (typeof document !== 'undefined' && !document.elementFromPoint) {
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => null,
    });
  }
});

describe('direct executeWithDiff · timeline and declared states', () => {
  let registry: UIBridgeRegistry;
  let handlers: ReturnType<typeof createHandlers>;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    handlers = createHandlers(registry, executor);
    container = document.createElement('div');
    document.body.appendChild(container);
    registry.registerState({ id: 'saved-toast', name: 'Saved toast', elements: [] });
    registry.registerElement('save', container, {
      type: 'custom',
      customActions: {
        save: {
          id: 'save',
          handler: () => {
            setTimeout(() => registry.activateState('saved-toast'), 50);
            return { ok: true };
          },
        },
        noop: { id: 'noop', handler: () => ({ ok: true }) },
      },
    });
  });

  afterEach(() => {
    container.remove();
    registry.clear();
  });

  it('a declared state the action enters answers enteredAtMs and appears as state-entered', async () => {
    const result = await handlers.executeWithDiff!({
      elementAction: { elementId: 'save', action: 'save' },
      settleTimeout: 1000,
      settleMinStable: 20,
      timelineInterval: 10,
      expectStates: ['saved-toast'],
      // Generous: the state enters at ~50ms; the window only bounds a loaded box.
      withinMs: 10_000,
    });
    expect(result.success).toBe(true);
    const timeline = (result.data as ActionDiffResult).timeline!;
    expect(
      timeline.events.some((e) => e.type === 'state-entered' && e.stateId === 'saved-toast')
    ).toBe(true);
    const outcome = timeline.summary.expectedStates[0].outcome;
    expect(outcome.status).toBe('measured');
    expect(outcome.status === 'measured' && 'enteredAtMs' in outcome.value).toBe(true);
  }, 30_000);

  it('a declared state the action never enters is a measured negative with its window', async () => {
    const result = await handlers.executeWithDiff!({
      elementAction: { elementId: 'save', action: 'noop' },
      settleTimeout: 500,
      settleMinStable: 20,
      timelineInterval: 10,
      expectStates: ['saved-toast'],
      withinMs: 150,
    });
    const timeline = (result.data as ActionDiffResult).timeline!;
    expect(timeline.summary.expectedStates[0].outcome).toMatchObject({
      status: 'measured',
      value: { notEnteredWithinMs: 150 },
    });
  }, 30_000);

  describe('aiExecute withDiff forwards the timeline fields', () => {
    let button: HTMLButtonElement;

    beforeEach(() => {
      button = document.createElement('button');
      button.textContent = 'Publish';
      Object.defineProperty(button, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      });
      // jsdom has no layout: give the button a box so the click is not refused.
      button.getBoundingClientRect = () => new DOMRect(0, 0, 80, 24);
      button.addEventListener('click', () => {
        setTimeout(() => registry.activateState('saved-toast'), 30);
      });
      document.body.appendChild(button);
      registry.registerElement('publish-button', button, {
        type: 'button',
        label: 'Publish',
        actions: ['click'],
      });
    });

    afterEach(() => button.remove());

    it('expectStates + withinMs are answered; timeline: false opts out', async () => {
      const withTimeline = await handlers.aiExecute!(
        aiExecuteRequest({
          instruction: 'click Publish',
          withDiff: true,
          settleMinStable: 20,
          timelineInterval: 10,
          expectStates: ['saved-toast'],
          withinMs: 10_000,
        })
      );
      expect(withTimeline.success).toBe(true);
      expect(withTimeline.data?.success).toBe(true);
      expect(
        readField(withTimeline.data, 'timeline', 'summary', 'expectedStates', 0)
      ).toMatchObject({
        stateId: 'saved-toast',
        outcome: { status: 'measured', value: { enteredAtMs: expect.any(Number) } },
      });

      const without = await handlers.aiExecute!(
        aiExecuteRequest({
          instruction: 'click Publish',
          withDiff: true,
          settleMinStable: 10,
          timeline: false,
        })
      );
      expect(without.success).toBe(true);
      expect(readField(without.data, 'timeline')).toBeUndefined();
    }, 30_000);

    it('a confidenceThreshold the match cannot meet refuses the click', async () => {
      let clicks = 0;
      button.addEventListener('click', () => clicks++);
      const request = {
        instruction: 'click Publish',
        confidenceThreshold: 1.01,
        settleMinStable: 10,
      };

      const viaExecute = await handlers.aiExecute!(
        aiExecuteRequest({ ...request, withDiff: true })
      );
      const viaRoute = await handlers.executeWithDiff!(request);

      expect([viaExecute.success, viaRoute.success]).toEqual([false, false]);
      expect(clicks).toBe(0);
    }, 30_000);

    it('a FAILED action is an outer failure, the merged diff result kept under data', async () => {
      const result = await handlers.aiExecute!(
        aiExecuteRequest({
          instruction: 'click Nonexistent widget',
          withDiff: true,
          settleMinStable: 10,
          timelineInterval: 10,
        })
      );
      expect(result.success).toBe(false);
      expect(String(result.error).length).toBeGreaterThan(0);
      expect(typeof result.code).toBe('string');
      expect(result.data?.success).toBe(false);
      expect(readField(result.data, 'actionSuccess')).toBe(false);
      expect(readField(result.data, 'diff')).toBeDefined();
      expect(readField(result.data, 'timeline')).toBeDefined();
    }, 30_000);

    it('plain aiExecute (no withDiff): a FAILED action is an outer failure, the response under data', async () => {
      const failed = await handlers.aiExecute!({
        instruction: 'click Nonexistent widget',
      });
      expect(failed.success).toBe(false);
      expect(String(failed.error).length).toBeGreaterThan(0);
      expect(typeof failed.code).toBe('string');
      expect(failed.data?.success).toBe(false);

      const ok = await handlers.aiExecute!({ instruction: 'click Publish' });
      expect(ok.success).toBe(true);
      expect(ok.data?.success).toBe(true);
    }, 30_000);
  });
});

it('createHandlers inline: executeWithDiff answers an Observation-shaped timeline summary by default, and an expectStates miss is notEnteredWithinMs', async () => {
  const registry = new UIBridgeRegistry();
  const handlers = createHandlers(registry, new DefaultActionExecutor(registry));
  const host = document.createElement('div');
  document.body.appendChild(host);
  registry.registerState({ id: 'saved-toast', name: 'Saved toast', elements: [] });
  registry.registerElement('noop-host', host, {
    type: 'custom',
    customActions: { noop: { id: 'noop', handler: () => ({ ok: true }) } },
  });
  try {
    // No `timeline` option: the timeline is on by default.
    const plain = await handlers.executeWithDiff!({
      elementAction: { elementId: 'noop-host', action: 'noop' },
      settleMinStable: 20,
      timelineInterval: 10,
    });
    expect(plain.success).toBe(true);
    const summary = (plain.data as ActionDiffResult).timeline!.summary;
    for (const field of [summary.firstResponseMs, summary.layoutShiftTotal]) {
      expect(['measured', 'absent', 'unknown']).toContain(field.status);
      expect(field.provenance).toMatchObject({
        producer: { id: expect.any(String), version: expect.any(String) },
        evaluatedAt: expect.any(String),
        coverage: expect.any(Object),
      });
    }

    const missed = await handlers.executeWithDiff!({
      elementAction: { elementId: 'noop-host', action: 'noop' },
      settleMinStable: 20,
      timelineInterval: 10,
      expectStates: ['saved-toast'],
      withinMs: 150,
    });
    expect((missed.data as ActionDiffResult).timeline!.summary.expectedStates[0]).toMatchObject({
      stateId: 'saved-toast',
      outcome: { status: 'measured', value: { notEnteredWithinMs: 150 } },
    });
  } finally {
    host.remove();
    registry.clear();
  }
}, 30_000);

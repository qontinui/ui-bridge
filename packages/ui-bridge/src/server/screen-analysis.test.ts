/**
 * `GET /ai/analyze` (`getScreenAnalysis`): one producer
 * (`../ai/screen-analysis.ts`) behind both in-process handler sets and the
 * page's relay command.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ScreenAnalysis } from '../ai';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { ControlSnapshot } from '../control';
import { makeControlSnapshot } from '../control/__fixtures__/control-snapshot';
import { executeCommand } from '../react/commandHandlers';
import { createAIHandlers, createHandlers, type CreateHandlersConfig } from './handlers';
import { fakeRegistryLike, makeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

const QUIET: CreateHandlersConfig = { idleDetection: false, networkMonitoring: false };

type Row = ControlSnapshot['elements'][number];

function row(id: string, state: Partial<Row['state']> = {}): Row {
  return {
    id,
    type: 'button',
    actions: ['click'],
    registeredAt: 0,
    mounted: true,
    state: {
      visible: true,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      ariaBusy: false,
      focused: false,
      rect: { x: 1, y: 2, width: 3, height: 4, top: 2, right: 4, bottom: 6, left: 1 },
      ...state,
    },
  };
}

beforeEach(() => {
  resetGlobalRegistry();
  const save = document.createElement('button');
  save.textContent = 'Save';
  document.body.appendChild(save);
  getGlobalRegistry().registerElement('save', save, { type: 'button', label: 'Save' });
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

const DOORS: Array<[string, () => Promise<ScreenAnalysis>]> = [
  [
    'createHandlers',
    async () =>
      (
        await createHandlers(
          makeRegistryLike(),
          makeActionExecutorLike(),
          QUIET
        ).getScreenAnalysis()
      ).data!,
  ],
  [
    'createAIHandlers',
    async () =>
      (await createAIHandlers(makeRegistryLike(), makeActionExecutorLike()).getScreenAnalysis())
        .data!,
  ],
  [
    'the relay command',
    async () => {
      const registry = getGlobalRegistry();
      return (await executeCommand(
        'getScreenAnalysis',
        {},
        {
          registry,
          elements: registry.getAllElements(),
          components: [],
          workflows: [],
          getElement: (id) => registry.getElement(id),
        }
      )) as ScreenAnalysis;
    },
  ],
];

describe.each(DOORS)('%s', (_name, read) => {
  it('answers the screen, its elements grouped by category', async () => {
    const analysis = await read();

    const rows = Object.values(analysis.elements).flat();
    expect(rows.map((r) => r.id)).toEqual(['save']);
    expect(rows[0]).toMatchObject({ type: 'button', label: 'Save', enabled: true });
    expect(analysis.summary).toEqual(expect.any(String));
    expect(analysis.errors).toMatchObject({ count: 0, health: 'healthy', hasErrorOverlay: false });
    expect(analysis.loading).toEqual({ isLoading: false, inFlightRequests: 0, activeWorkflows: 0 });
    expect(analysis.modals).toEqual([]);
    expect(analysis.toasts).toEqual([]);
  });
});

describe('a compact row', () => {
  it('says why it is not visible, and only then', async () => {
    const elements = [row('a'), row('c', { visible: false, visibilityReason: 'unmeasured' })];
    const registry = fakeRegistryLike({ createSnapshot: () => makeControlSnapshot({ elements }) });
    const { data } = await createHandlers(
      registry,
      makeActionExecutorLike(),
      QUIET
    ).getScreenAnalysis();

    const rows = Object.values(data!.elements).flat();
    expect(rows.find((r) => r.id === 'c')).toMatchObject({
      visible: false,
      visibilityReason: 'unmeasured',
    });
    expect(rows.find((r) => r.id === 'a')).not.toHaveProperty('visibilityReason');
    expect(rows.find((r) => r.id === 'a')).toMatchObject({ bounds: [1, 2, 3, 4] });
  });

  it('answers SCREEN_ANALYSIS_ERROR as a failure when the snapshot throws', async () => {
    const registry = fakeRegistryLike({
      createSnapshot: () => {
        throw new Error('boom');
      },
    });
    const res = await createHandlers(registry, makeActionExecutorLike(), QUIET).getScreenAnalysis();
    expect(res).toMatchObject({ success: false, error: 'boom', code: 'UB-UNKNOWN-ERROR' });
  });
});

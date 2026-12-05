/**
 * The state routes of `createHandlers` over a REAL `UIBridgeRegistry`.
 *
 * `RegistryLike` used to type `getActiveStates` as `UIState[]` and
 * `canExecuteTransition` as `{ canExecute, reason? }`, while the registry
 * answers ids and a bare boolean. The handlers forwarded whatever came back,
 * so `GET /control/states/active` answered `['home']` where its type promises
 * states, and `canExecuteTransition` answered `true` where it promises
 * `{ canExecute: true }`. The handlers now normalize both forms.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createHandlers, type RegistryLike } from './handlers';

const HOME = { id: 'home', name: 'Home', elements: [] };

describe('createHandlers state routes over a real registry', () => {
  beforeEach(() => {
    resetGlobalRegistry();
    const registry = getGlobalRegistry();
    registry.registerState(HOME);
    registry.registerState({ id: 'settings', name: 'Settings', elements: [] });
    registry.registerTransition({
      id: 'open-settings',
      name: 'Open settings',
      fromStates: ['home'],
      activateStates: ['settings'],
      exitStates: ['home'],
    });
    registry.activateState('home');
  });

  afterEach(() => {
    resetGlobalRegistry();
  });

  const handlers = () =>
    createHandlers(getGlobalRegistry(), createActionExecutor(getGlobalRegistry()), {});

  it('getActiveStates answers whole states, not the registry’s ids', async () => {
    expect((await handlers().getActiveStates()).data).toEqual([HOME]);
  });

  it('canExecuteTransition answers the verdict object, not a bare boolean', async () => {
    expect((await handlers().canExecuteTransition('open-settings')).data).toEqual({
      canExecute: true,
    });
    expect((await handlers().canExecuteTransition('no-such')).data).toEqual({
      canExecute: false,
    });
  });

  it('passes a registry that already answers whole states and verdicts through', async () => {
    const reg = getGlobalRegistry();
    const fake: RegistryLike = {
      getAllElements: () => [],
      getElement: () => undefined,
      getAllComponents: () => [],
      getComponent: () => undefined,
      createSnapshot: () => reg.createSnapshot(),
      getActiveStates: () => [HOME],
      canExecuteTransition: () => ({ canExecute: false, reason: 'blocked by a modal' }),
    };
    const h = createHandlers(fake, createActionExecutor(reg), {});
    expect((await h.getActiveStates()).data).toEqual([HOME]);
    expect((await h.canExecuteTransition('open-settings')).data).toEqual({
      canExecute: false,
      reason: 'blocked by a modal',
    });
  });
});

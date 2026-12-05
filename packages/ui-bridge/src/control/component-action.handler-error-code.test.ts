/**
 * A component action's typed handler throw keeps its `code` — on every
 * transport, exactly as an element custom action's does.
 *
 * THE DEFECT: `executeComponentAction`'s catch kept only the message, while
 * the element path hoisted the handler's `code` (`readHandlerErrorEnvelope`).
 * A component action refusing with, say, `point_outside_canvas` reached the
 * caller as a bare `UB-ACTION-FAILED`, so the reason survived only as prose.
 *
 * The contract pinned here, for the executor, the relay (`executeCommand`)
 * and the server (`createHandlers`):
 *   1. `code` is hoisted to the response top level.
 *   2. The code and the handler's other fields ride in `failureDetails.context`.
 *   3. `failureDetails.errorCode` stays `UB-ACTION-FAILED`.
 *   4. An untyped `Error` keeps the generic shape: no `code`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UIBridgeRegistry, getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor, createActionExecutor } from './action-executor';
import type { ComponentActionResponse } from './types';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { createHandlers } from '../server/handlers';

function typedRefusal(): Error {
  const err = new Error('the point (900, 20) lies outside the 800 x 600 canvas');
  Object.assign(err, { code: 'point_outside_canvas', x: 900, y: 20 });
  return err;
}

function registerScene(registry: UIBridgeRegistry): void {
  registry.registerComponent('scene', {
    name: 'Scene',
    actions: [
      {
        id: 'pick',
        handler: () => {
          throw typedRefusal();
        },
      },
      {
        id: 'save',
        handler: () => {
          throw new Error('disk full');
        },
      },
    ],
  });
}

const TYPED = {
  success: false,
  error: 'the point (900, 20) lies outside the 800 x 600 canvas',
  code: 'point_outside_canvas',
  errorCode: 'UB-ACTION-FAILED',
  context: { action: 'pick', code: 'point_outside_canvas', x: 900, y: 20 },
};

const UNTYPED = {
  success: false,
  error: 'disk full',
  code: undefined,
  errorCode: 'UB-ACTION-FAILED',
  context: { action: 'save' },
};

function shapeOf(response: ComponentActionResponse) {
  return {
    success: response.success,
    error: response.error,
    code: response.code,
    errorCode: response.failureDetails?.errorCode,
    context: response.failureDetails?.context,
  };
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

describe('a component action handler’s typed throw keeps its code', () => {
  beforeEach(() => {
    resetGlobalRegistry();
    registerScene(getGlobalRegistry());
  });

  afterEach(() => {
    resetGlobalRegistry();
  });

  it('through the executor', async () => {
    const executor = new DefaultActionExecutor(getGlobalRegistry());
    expect(shapeOf(await executor.executeComponentAction('scene', { action: 'pick' }))).toEqual(
      TYPED
    );
    expect(shapeOf(await executor.executeComponentAction('scene', { action: 'save' }))).toEqual(
      UNTYPED
    );
  });

  it('through the relay (executeCommand)', async () => {
    const run = async (action: string) =>
      (await executeCommand(
        'executeComponentAction',
        { id: 'scene', request: { action } } as never,
        emptyBridge
      )) as ComponentActionResponse;
    expect(shapeOf(await run('pick'))).toEqual(TYPED);
    expect(shapeOf(await run('save'))).toEqual(UNTYPED);
  });

  it('through the server handlers (both component-action routes)', async () => {
    const handlers = createHandlers(
      getGlobalRegistry(),
      createActionExecutor(getGlobalRegistry()),
      { consoleCapture: null as never }
    );
    const viaRequest = await handlers.executeComponentAction('scene', { action: 'pick' });
    const viaRoute = await handlers.invokeComponentAction('scene', 'pick', {});
    expect(shapeOf(viaRequest.data as ComponentActionResponse)).toEqual(TYPED);
    expect(shapeOf(viaRoute.data as ComponentActionResponse)).toEqual(TYPED);
    const untyped = await handlers.invokeComponentAction('scene', 'save', {});
    expect(shapeOf(untyped.data as ComponentActionResponse)).toEqual(UNTYPED);
  });
});

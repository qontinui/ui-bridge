import { DEV_CONTROLS_DISABLED_CODE } from '@qontinui/ui-bridge';
import type { SceneTimeControl } from './types';

/**
 * The answer when the time control may not run here: a production build, or a
 * realm that has not opted into dev controls (core `dev-controls.ts`).
 */
export function timeControlUnavailable(
  reason: 'dev_controls_disabled' | 'production_build'
): Extract<SceneTimeControl, { enabled: false }> {
  return {
    enabled: false,
    code: DEV_CONTROLS_DISABLED_CODE,
    reason,
    error:
      reason === 'production_build'
        ? 'The scene time control is a dev control and is compiled out of production builds.'
        : 'The scene time control is a dev control and this realm has not opted in: call ' +
          'enableDevControls() from @qontinui/ui-bridge, or pass features.devControls to UIBridgeProvider, in a development build.',
  };
}

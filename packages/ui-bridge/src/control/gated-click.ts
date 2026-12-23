/**
 * The gated click of the click-by doors (`clickByText`, `clickBySelector`):
 * the pre-dispatch gates an element action's `click` meets, then the shared
 * primary-click sequence. Those doors resolve a node themselves and never
 * reach `performAction` or the relay's `executeElementAction`, so without this
 * they clicked a disabled or fully covered element and answered `clicked: true`.
 *
 * Both dispatchers pass it to the page primitives (`server/page-primitives.ts`),
 * and it is exported from `@qontinui/ui-bridge/control` for a host that answers
 * click-by-text / click-by-selector over its own transport.
 */

import type { UiBridgeErrorCode } from '../diagnostics';
import {
  blockedMessage,
  getClickRefusal,
  getClickVisibilityReason,
  refuseWhenBlocked,
} from './action-wait';
import { clickTargetArm } from './element-arms';
import { primaryClick } from './pointer-input';
import type { MouseAction } from './types';

/** Why a {@link gatedPrimaryClick} dispatched nothing. */
export interface ClickRefusal {
  code: UiBridgeErrorCode;
  error: string;
  /** With `UB-ELEM-BLOCKED`: what covers the target, and how much of it. */
  occludedBy?: string;
  occludedPct?: number;
}

/**
 * Click `element` at `position` (its centre when unset) as a user's press
 * would, or answer why it was refused, having dispatched nothing: not rendered,
 * disabled, or measured covered by another element.
 *
 * @example
 * ```ts
 * const refusal = await gatedPrimaryClick(button);
 * if (refusal?.code === 'UB-ELEM-BLOCKED') console.log(`covered by ${refusal.occludedBy}`);
 * ```
 */
export async function gatedPrimaryClick(
  element: HTMLElement | SVGElement,
  position?: MouseAction['position']
): Promise<ClickRefusal | null> {
  const refusal = stateRefusal(element);
  if (refusal) return refusal;
  const arm = clickTargetArm(element);
  if (!arm.ok) return { code: 'UB-ACTION-FAILED', error: arm.message };
  const covered = refuseWhenBlocked(element, 'click', { position }, false);
  if (covered) {
    const blocked = await covered;
    if (blocked) {
      return {
        code: 'UB-ELEM-BLOCKED',
        error: blockedMessage('click', blocked),
        occludedBy: blocked.occludedBy,
        occludedPct: blocked.occludedPct,
      };
    }
    const changed = stateRefusal(element);
    if (changed) return changed;
  }
  await primaryClick(arm.target, { position });
  return null;
}

/** The refusal of a click the element's own state makes impossible: not rendered, or disabled. */
function stateRefusal(element: HTMLElement | SVGElement): ClickRefusal | null {
  const hidden = getClickVisibilityReason(element);
  if (hidden) {
    return {
      code: 'UB-ELEM-NOT-VISIBLE',
      error: `element is not visible (${hidden}); click was not dispatched`,
    };
  }
  const disabled = getClickRefusal(element, 'click');
  if (disabled) {
    return {
      code: 'UB-ELEM-DISABLED',
      error: `element is disabled (${disabled.reasons.join(', ')}); click was not dispatched`,
    };
  }
  return null;
}

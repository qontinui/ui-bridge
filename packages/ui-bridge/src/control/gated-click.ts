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

import type { ActionActuation } from '../core/types';
import type { UiBridgeErrorCode } from '../diagnostics';
import {
  blockedMessage,
  getClickRefusal,
  getClickVisibilityReason,
  refuseWhenBlocked,
} from './action-wait';
import { ActuationRecorder } from './actuation';
import { clickTargetArm } from './element-arms';
import { primaryClick } from './pointer-input';
import type { MouseAction } from './types';

/** What a {@link gatedPrimaryClick} did: clicked, and how, or refused. */
export type GatedClickOutcome =
  | { ok: true; actuation: ActionActuation }
  | ({ ok: false } & ClickRefusal);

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
 * would, and answer how it was actuated; or answer why it was refused, having
 * dispatched nothing: not rendered, disabled, or measured covered by another
 * element.
 *
 * @example
 * ```ts
 * const click = await gatedPrimaryClick(button);
 * if (click.ok) console.log(click.actuation.userEquivalent);
 * else if (click.code === 'UB-ELEM-BLOCKED') console.log(`covered by ${click.occludedBy}`);
 * ```
 */
export async function gatedPrimaryClick(
  element: HTMLElement | SVGElement,
  position?: MouseAction['position']
): Promise<GatedClickOutcome> {
  const refusal = stateRefusal(element);
  if (refusal) return { ok: false, ...refusal };
  const arm = clickTargetArm(element);
  if (!arm.ok) return { ok: false, code: 'UB-ACTION-FAILED', error: arm.message };
  const covered = refuseWhenBlocked(element, 'click', { position }, false);
  if (covered) {
    const blocked = await covered;
    if (blocked) {
      return {
        ok: false,
        code: 'UB-ELEM-BLOCKED',
        error: blockedMessage('click', blocked),
        occludedBy: blocked.occludedBy,
        occludedPct: blocked.occludedPct,
      };
    }
    const changed = stateRefusal(element);
    if (changed) return { ok: false, ...changed };
  }
  const actuation = ActuationRecorder.forElement(element, 'click', { position }, false);
  await primaryClick(arm.target, { position });
  return { ok: true, actuation: actuation.report() };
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

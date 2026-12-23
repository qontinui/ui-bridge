/**
 * Type-level test: the public shape of `ActionWindowRegistry` is the one its
 * `globalThis` key is versioned for. Typechecked by `npm run typecheck`
 * (tsconfig includes `.test-d.ts`; vitest does not run it) — see
 * `core/redaction.brand.test-d.ts` for the mechanism.
 *
 * Two SDK releases on one page share the instance behind an equal key, so the
 * side that did not create it calls methods of the other's class. When a line
 * below stops typechecking, a public member was added, renamed or removed, or
 * its parameters or result changed: bump the version in `GLOBAL_KEY`, remove
 * `UNVERSIONED_KEY` (see `action-window-registry.ts`), and then record the new
 * shape here.
 */

import type {
  ActionWindowHandle,
  ActionWindowRegistry,
  ConcurrentChange,
  ConcurrentObservations,
} from './action-window-registry';

// The data that crosses the shared instance is written out, so that a change to
// it fails here too. The handle is only ever a number at runtime.

interface ChangeAtV1 {
  kind: 'appeared' | 'disappeared' | 'modified' | 'content' | 'page';
  elementId?: string;
  description?: string;
  type?: string;
  semanticType?: string;
  property?: string;
  visibilityReason?: string;
  occludedBy?: string;
}

interface ObservationsAtV1 {
  saw: boolean;
  changes: ConcurrentChange[];
  overflow: boolean;
}

/** The shape shared under `__uiBridgeActionWindowRegistry@v1`. */
interface ShapeAtV1 {
  beginAction(
    requestId: string,
    action: string,
    nowMs: number,
    maxOpenMs?: number
  ): ActionWindowHandle;
  anchorSettle(handle: ActionWindowHandle, settleStartMs: number, settleMs: number): boolean;
  end(handle: ActionWindowHandle): void;
  isWithinAnyWindow(atMs: number): boolean;
  recordConcurrentObservation(atMs: number, changes: readonly ConcurrentChange[]): void;
  concurrentObservations(handle: ActionWindowHandle): ConcurrentObservations;
  readonly openCount: number;
}

/** `true` only when the two are the same type, optional and readonly included. */
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** `keyof` of a class lists its public members only. */
type PublicShape = { [K in keyof ActionWindowRegistry]: ActionWindowRegistry[K] };

const unchanged: Same<PublicShape, { [K in keyof ShapeAtV1]: ShapeAtV1[K] }> = true;
void unchanged;

const dataUnchanged: [
  Same<ConcurrentChange, ChangeAtV1>,
  Same<ConcurrentObservations, ObservationsAtV1>,
  ActionWindowHandle extends number ? true : false,
] = [true, true, true];
void dataUnchanged;

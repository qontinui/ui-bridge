/**
 * Health's `drawn` half (plan D14): what the last completed readback says
 * about the snapshot's visibility claim for the entity it read. Health adds no
 * render: it keeps only the readbacks an agent asked for (`readback.ts`
 * records each one it completes), and an unstable readback is `unknown`,
 * never `disagrees`.
 */
import type { SceneDrawnHealth, SceneVisibility } from '../types';

/** One completed readback, as `readback.ts` records it into the runtime. */
export interface ReadbackOutcome {
  entityId: string;
  /** The scene's frame the readback was taken at. */
  frame: number;
  /** What the snapshot called the entity when the readback measured it. */
  visibility: SceneVisibility;
  /** The readback's `differs`: `null` when its stability control failed. */
  differs: boolean | null;
}

/** `drawn` for the last completed readback, or for none (`null`). */
export function drawnHealth(outcome: ReadbackOutcome | null): SceneDrawnHealth {
  if (outcome === null) return { agreement: 'unknown', unknownReason: 'no-readback' };
  const { entityId, frame, visibility, differs } = outcome;
  const reading = { entityId, frame, visibility, differs };
  if (differs === null) return { agreement: 'unknown', unknownReason: 'unstable', ...reading };
  if (visibility === 'visible') {
    return { agreement: differs ? 'agrees' : 'disagrees', ...reading };
  }
  if (visibility === 'occluded') {
    return differs
      ? { agreement: 'unknown', unknownReason: 'occlusion-is-sampled', ...reading }
      : { agreement: 'agrees', ...reading };
  }
  return { agreement: 'unknown', unknownReason: 'no-visibility-claim', ...reading };
}

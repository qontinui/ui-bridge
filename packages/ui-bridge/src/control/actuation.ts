/**
 * How an action was actuated, and whether a user could have done the same:
 * the `actuation` every dispatched action's response carries.
 *
 * Both element-action doors (`performAction` and the relay's
 * `executeElementAction`), the click-by doors and the component-action
 * executor build it here, so one action reads the same whichever door ran it.
 * A refused action dispatched nothing and carries none.
 *
 * `userEquivalent` is evidence about the PATH, never a claim that a user acted:
 * every activation here is script-dispatched.
 *
 * Plan `2026-11-06-a-ui-action-counts-as-user-evidence-only-when-a-user-could-have-performed-it`,
 * B-D3.
 */

import { isEmbedded, measureReachability, type ReachabilityReading } from '../core/reachability';
import { isGeometryPointerVerb } from '../core/geometry-element';
import type { ActionActuation, ActuationPath, GeometryPointerVerb } from '../core/types';
import {
  Observation,
  type ObservationProvenance,
  type UnmeasuredDimension,
} from '../observation/observation';
import { isProgrammaticDispatch, LABEL_PRESS_ACTIONS, readReachability } from './action-wait';
import { checkArm, clickTargetArm, toggleArm } from './element-arms';

// Injected at build time by tsup's `define` (see `react/UIBridgeProviderInit.ts`).
declare const __SDK_VERSION__: string;

const PRODUCER_ID = 'sdk/action/reachability';

function provenance(
  coverage: { considered: number; measured: number; unmeasured?: UnmeasuredDimension[] },
  source: Record<string, unknown> | null = null
): ObservationProvenance {
  const now = new Date();
  return Observation.provenance({
    producer: {
      id: PRODUCER_ID,
      version: typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : 'unknown',
    },
    observedAt: now,
    evaluatedAt: now,
    coverage: { ...coverage, unmeasured: coverage.unmeasured ?? [] },
    source,
  });
}

type Reachability = Pick<ActionActuation, 'reachability' | 'occludedBy'>;

/** A reachability nothing could judge: `input_missing` with no box to sample, else `hit_test_unmeasurable`. */
function unjudged(code: 'input_missing' | 'hit_test_unmeasurable', detail: string): Reachability {
  return {
    reachability: Observation.unknown(
      code,
      detail,
      provenance({
        considered: 1,
        measured: 0,
        unmeasured: [{ dimension: 'reachability', count: 1, code }],
      })
    ),
  };
}

/** The measured reading as the response's observation, its unjudged points counted by arm. */
function observeReading(reading: ReachabilityReading): Reachability {
  const byArm = new Map<string, number>();
  for (const { arm } of reading.unmeasured) byArm.set(arm, (byArm.get(arm) ?? 0) + 1);
  if (reading.verdict === 'unknown' && !byArm.has(reading.arm)) {
    return unjudged(
      reading.arm === 'zero-rect' ? 'input_missing' : 'hit_test_unmeasurable',
      reading.arm
    );
  }
  // An off-screen box has no sample point: the box itself is what was measured.
  const considered = Math.max(1, reading.sampled);
  const prov = provenance({
    considered,
    measured: considered - reading.unmeasured.length,
    unmeasured: [...byArm].map(([arm, count]) => ({
      dimension: `hit-point:${arm}`,
      count,
      code: 'hit_test_unmeasurable',
    })),
  });
  if (reading.verdict === 'unknown') {
    return { reachability: Observation.unknown('hit_test_unmeasurable', reading.arm, prov) };
  }
  return {
    reachability: Observation.measured(reading.verdict, prov),
    ...(reading.verdict === 'blocked' ? { occludedBy: reading.occludedBy } : {}),
  };
}

/**
 * The class of the branch a built-in verb runs on `element`, read before it
 * runs. A composite takes the class of its least user-equivalent step, so
 * `hoverClick` is its forced hover and a combobox `select` its bare option
 * click.
 */
function builtInPath(element: HTMLElement | SVGElement, action: string): ActuationPath {
  switch (action) {
    case 'click':
    case 'doubleClick':
    case 'rightClick':
    case 'middleClick':
    case 'drag':
      return 'pointer-sequence';
    case 'hover':
    case 'unhover':
    case 'hoverClick':
      return 'emulated-hover';
    case 'sendKeys':
      // Into a field, the value is written by script beside the key events.
      return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? 'programmatic-state'
        : 'key-sequence';
    case 'check':
    case 'uncheck':
    case 'toggle': {
      const arm = action === 'toggle' ? toggleArm(element) : checkArm(element, action === 'check');
      return arm.ok ? arm.path : 'programmatic-state';
    }
    default:
      return 'programmatic-state';
  }
}

/** The node a verb lands on: a clicked `<details>` is pressed through its `<summary>`. */
function landingNode(element: HTMLElement | SVGElement, action: string): HTMLElement | SVGElement {
  if (action !== 'click' && action !== 'doubleClick' && action !== 'hoverClick') return element;
  const arm = clickTargetArm(element);
  return arm.ok ? arm.target : element;
}

/**
 * One action's actuation, built as it runs: made immediately before the
 * dispatch, corrected by the two steps only the dispatch can observe, and read
 * once the response is built.
 */
export class ActuationRecorder {
  private heldFocus = false;

  private constructor(
    private readonly path: ActuationPath,
    private reach: Reachability,
    private readonly programmatic: boolean,
    private readonly read: () => Reachability = () => reach
  ) {}

  /** An action on a DOM element. `custom`: the element's own handler runs it. */
  static forElement(
    element: HTMLElement | SVGElement,
    action: string,
    params: Record<string, unknown> | undefined,
    custom: boolean
  ): ActuationRecorder {
    const path = custom ? 'handler-invoke' : builtInPath(element, action);
    const node = custom ? element : landingNode(element, action);
    const read = () =>
      observeReading(
        isGeometryPointerVerb(action)
          ? readReachability(node, params, action)
          : action === 'drag' && !custom
            ? readReachability(node, { position: params?.sourceOffset }, action)
            : // `scroll`'s `position` is a scroll offset, not a point on the element.
              measureReachability(node, { viaLabel: LABEL_PRESS_ACTIONS.has(action) })
      );
    return new ActuationRecorder(path, read(), isProgrammaticDispatch(params), read);
  }

  /** A geometry entity's pointer verb: its reader probed the page at the point, and `dom` is its answer. */
  static forGeometryPointer(
    action: GeometryPointerVerb,
    params: Record<string, unknown> | undefined,
    detail: Record<string, unknown> | undefined
  ): ActuationRecorder {
    let reach: Reachability;
    if (detail?.dom !== 'clear') {
      reach = unjudged(
        'hit_test_unmeasurable',
        detail?.dom === 'not-measured'
          ? 'geometry-dom-not-measured'
          : 'geometry-reader-reports-no-dom-probe'
      );
    } else if (isEmbedded()) {
      reach = unjudged('hit_test_unmeasurable', 'embedding-frame');
    } else {
      reach = {
        reachability: Observation.measured(
          'reachable',
          provenance({ considered: 1, measured: 1 }, { reader: 'pointerTarget' })
        ),
      };
    }
    const path =
      action === 'hover' || action === 'hoverClick' ? 'emulated-hover' : 'pointer-sequence';
    return new ActuationRecorder(path, reach, isProgrammaticDispatch(params));
  }

  /** An action with no box of its own: a component's, or a geometry entity's handler. */
  static forHandlerWithoutBox(detail: string): ActuationRecorder {
    return new ActuationRecorder('handler-invoke', unjudged('input_missing', detail), false);
  }

  /** `hoverClick`: the reading its own hover revealed replaces the one at rest. */
  readonly measured = (reading: ReachabilityReading): void => {
    this.reach = observeReading(reading);
  };

  /**
   * Read the element again, immediately before its press: a `drag` first
   * scrolls its drop target into view, and a combobox `select` may have waited
   * for a cover to leave.
   */
  readonly remeasure = (): void => {
    this.reach = this.read();
  };

  /** `sendKeys`: whether `target` holds focus after its `focus()`, before the first key. */
  readonly focused = (target: HTMLElement | SVGElement): void => {
    this.heldFocus = (target.getRootNode() as Document | ShadowRoot).activeElement === target;
  };

  report(): ActionActuation {
    const { reachability } = this.reach;
    const userEquivalent =
      !this.programmatic &&
      ((this.path === 'pointer-sequence' &&
        reachability.status === 'measured' &&
        reachability.value === 'reachable') ||
        (this.path === 'key-sequence' && this.heldFocus));
    return { path: this.path, userEquivalent, ...this.reach };
  }
}

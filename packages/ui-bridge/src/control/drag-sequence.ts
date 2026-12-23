/**
 * Drag sequence — shared by `DefaultActionExecutor` and the React command
 * handler, so both action paths honour one contract (the same arrangement as
 * `combobox-select.ts`).
 */

import { hasExplicitAriaRole } from '../core/aria-role';
import type { KeyModifiers } from '../core/key-events';
import { safeElementFromPoint } from '../core/reachability';
import { MOUSE_POINTER_ID } from './pointer-input';
import type { DragAction } from './types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The four modifier flags of a MouseEvent init, all false unless the request held them. */
interface ModifierFlags {
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** `DragAction.modifiers` as event init flags: held only when exactly `true`. */
function modifierFlagsOf(modifiers: KeyModifiers | undefined): ModifierFlags {
  return {
    ctrlKey: modifiers?.ctrl === true,
    shiftKey: modifiers?.shift === true,
    altKey: modifiers?.alt === true,
    metaKey: modifiers?.meta === true,
  };
}

/**
 * Create a mouse event at absolute client coordinates
 */
function createMouseEventAt(
  type: string,
  clientX: number,
  clientY: number,
  buttons: number,
  modifiers: ModifierFlags
): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons,
    clientX,
    clientY,
    ...modifiers,
  });
}

/**
 * Primary-button pointer event at absolute client coordinates — the drag
 * counterpart of `createPointerEvent` in `pointer-input.ts`. Drag handlers written against
 * Pointer Events (`onPointerDown` / `onPointerMove`, dnd-kit, most modern
 * React drag code) never see a mouse-only sequence, so a drag must emit both,
 * pointer first, as a real browser does. Returns null where `PointerEvent`
 * is unavailable (older jsdom); the mouse half still runs there.
 */
function createPointerEventAt(
  type: string,
  clientX: number,
  clientY: number,
  buttons: number,
  modifiers: ModifierFlags
): Event | null {
  if (typeof PointerEvent !== 'function') return null;
  // No `view: window` — see the jsdom note at pointer-input's createMouseEvent.
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    // A browser reports `button: -1` on a move (no button changed state) and
    // the default 0.5 pressure while a button is held.
    button: type === 'pointermove' ? -1 : 0,
    buttons,
    pressure: buttons !== 0 ? 0.5 : 0,
    clientX,
    clientY,
    pointerId: MOUSE_POINTER_ID,
    pointerType: 'mouse',
    isPrimary: true,
    ...modifiers,
  });
}

/** Dispatch a drag-sequence pointer event (when supported), then its mouse twin. */
function dispatchDragPair(
  target: EventTarget,
  pointerType: 'pointerdown' | 'pointermove' | 'pointerup',
  mouseType: 'mousedown' | 'mousemove' | 'mouseup',
  clientX: number,
  clientY: number,
  buttons: number,
  modifiers: ModifierFlags
): void {
  const pointer = createPointerEventAt(pointerType, clientX, clientY, buttons, modifiers);
  if (pointer) target.dispatchEvent(pointer);
  target.dispatchEvent(createMouseEventAt(mouseType, clientX, clientY, buttons, modifiers));
}

/**
 * Perform a drag operation by dispatching a sequence of pointer + mouse events.
 *
 * Follows the same composite pattern as the qontinui core library:
 * down on source → wait → move × N along path → up on target, where each step
 * is a pointer event followed by its mouse twin (as a real browser fires them).
 *
 * This is the ONE drag implementation: the HTTP action executor and the React
 * command handler (`executeElementAction`) both call it, so a drag request
 * behaves the same whichever path serves it.
 *
 * Optionally dispatches HTML5 drag events (dragstart/dragover/drop/dragend)
 * for apps that use the HTML5 Drag and Drop API instead of mouse events.
 *
 * A drag with nowhere to drop is refused (`ok: false`) before any event.
 * `beforePress` runs immediately before the press, after the drop target was
 * scrolled into view, which can have moved the source.
 */
export async function performDragSequence(
  sourceElement: HTMLElement | SVGElement,
  options: DragAction | undefined,
  resolveTarget: (target: NonNullable<DragAction['target']>) => HTMLElement | SVGElement | null,
  beforePress?: () => void
): Promise<{ ok: true; warning?: string } | { ok: false; message: string }> {
  const modifiers = modifierFlagsOf(options?.modifiers);
  // Check if element appears to be draggable
  const computedStyle = window.getComputedStyle(sourceElement);
  const isDraggable =
    ('draggable' in sourceElement && sourceElement.draggable) ||
    sourceElement.getAttribute('aria-grabbed') !== null ||
    hasExplicitAriaRole(sourceElement, 'slider') ||
    computedStyle.cursor === 'grab' ||
    computedStyle.cursor === 'move' ||
    computedStyle.cursor === 'grabbing';

  // Resolve (and scroll to) a named target BEFORE measuring anything: a
  // scroll moves the source too, so a source rect read first would put the
  // down event and the whole path off by the scroll distance.
  let targetElement: HTMLElement | SVGElement | null = null;
  if (!options?.targetPosition && options?.target) {
    let invalidSelector = false;
    try {
      targetElement = resolveTarget(options.target);
    } catch (error) {
      // `querySelector` throws on a selector that is not valid CSS. Any other
      // throw is the door's own refusal.
      if ((error as Error).name !== 'SyntaxError') throw error;
      // An odd `elementId` throws the same way, and the caller sent no selector.
      invalidSelector = !options.target.elementId;
    }
    if (!targetElement) {
      return {
        ok: false,
        message: invalidSelector
          ? `Drag target selector is not valid CSS: ${JSON.stringify(options.target)}`
          : `Drag target element not found: ${JSON.stringify(options.target)}`,
      };
    }
    // A real user can only drop on what is on screen. `instant`, so a page
    // with `scroll-behavior: smooth` has finished scrolling before the rects
    // below are read. (Optional call: jsdom lacks it.)
    targetElement.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }

  const sourceRect = sourceElement.getBoundingClientRect();
  const sourceX = sourceRect.left + (options?.sourceOffset?.x ?? sourceRect.width / 2);
  const sourceY = sourceRect.top + (options?.sourceOffset?.y ?? sourceRect.height / 2);

  // Resolve target position
  let targetX: number;
  let targetY: number;

  if (options?.targetPosition) {
    targetX = options.targetPosition.x;
    targetY = options.targetPosition.y;
  } else if (targetElement) {
    const targetRect = targetElement.getBoundingClientRect();
    targetX = targetRect.left + (options?.targetOffset?.x ?? targetRect.width / 2);
    targetY = targetRect.top + (options?.targetOffset?.y ?? targetRect.height / 2);
  } else {
    return { ok: false, message: 'Drag requires either target or targetPosition' };
  }

  const steps = options?.steps ?? 10;
  const holdDelay = options?.holdDelay ?? 100;
  const releaseDelay = options?.releaseDelay ?? 50;
  const stepDelay = options?.stepDelay ?? 0;

  beforePress?.();

  // 1. Dispatch pointerdown + mousedown on source (primary button held)
  dispatchDragPair(sourceElement, 'pointerdown', 'mousedown', sourceX, sourceY, 1, modifiers);

  // 2. Optionally dispatch dragstart (HTML5 mode, requires DragEvent support)
  const canHTML5 = options?.html5 && typeof DragEvent !== 'undefined';
  if (canHTML5) {
    sourceElement.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        cancelable: true,
        clientX: sourceX,
        clientY: sourceY,
        ...modifiers,
      })
    );
  }

  // 3. Wait hold delay (matches qontinui core's delay_between_mouse_down_and_move)
  if (holdDelay > 0) {
    await sleep(holdDelay);
  }

  // 4. Dispatch intermediate mousemove events along the path
  for (let i = 1; i <= steps; i++) {
    const progress = i / steps;
    const currentX = sourceX + (targetX - sourceX) * progress;
    const currentY = sourceY + (targetY - sourceY) * progress;

    // Find the element under the cursor. When the hit-test answers nothing,
    // the last move belongs to the named target (it is where the pointer
    // arrives); earlier ones stay on the source.
    const dispatchTarget =
      safeElementFromPoint(currentX, currentY) ||
      (i === steps ? targetElement : null) ||
      sourceElement;

    dispatchDragPair(dispatchTarget, 'pointermove', 'mousemove', currentX, currentY, 1, modifiers);

    if (canHTML5) {
      dispatchTarget.dispatchEvent(
        new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          clientX: currentX,
          clientY: currentY,
          ...modifiers,
        })
      );
    }

    // Let the page re-render after each move, so a widget that follows the
    // pointer is still under it when the next move — or the drop — is
    // hit-tested.
    if (stepDelay > 0) {
      await sleep(stepDelay);
    }
  }

  // 5. Dispatch pointerup + mouseup on the element under the final position.
  // When the hit-test answers nothing (jsdom, or a point outside the
  // viewport) a named target element is the honest fallback, not the source.
  const dropTarget = safeElementFromPoint(targetX, targetY) || targetElement || sourceElement;

  dispatchDragPair(dropTarget, 'pointerup', 'mouseup', targetX, targetY, 0, modifiers);

  // 6. Optionally dispatch drop + dragend (HTML5 mode)
  if (canHTML5) {
    dropTarget.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: targetX,
        clientY: targetY,
        ...modifiers,
      })
    );
    sourceElement.dispatchEvent(
      new DragEvent('dragend', {
        bubbles: true,
        cancelable: true,
        clientX: targetX,
        clientY: targetY,
        ...modifiers,
      })
    );
  }

  // 7. Wait release delay (matches qontinui core's delay_after_drag)
  if (releaseDelay > 0) {
    await sleep(releaseDelay);
  }

  return {
    ok: true,
    warning: isDraggable
      ? undefined
      : 'Element does not appear to be draggable (no draggable attribute, aria-grabbed, or grab/move cursor). Drag events were dispatched but may have no effect.',
  };
}

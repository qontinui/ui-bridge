// WeakRef is ES2021; the package compiles against ES2020's lib, and every
// runtime its tests run on has it.
/// <reference lib="es2021.weakref" />
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';

import type { AnyCapturedEvent, ConsoleCapturedEvent } from '../browser-capture-types';
import { attempt, describeThrown, dispatchOnWindow, type Outcome } from './__tests__/thrown';
import { installConsoleCapture } from './console';

type ConsoleLevel = ConsoleCapturedEvent['level'];

interface Snapshot {
  error: typeof console.error;
  warn: typeof console.warn;
  debug: typeof console.debug;
  log: typeof console.log;
  info: typeof console.info;
}

function snapshotConsole(): Snapshot {
  return {
    error: console.error,
    warn: console.warn,
    debug: console.debug,
    log: console.log,
    info: console.info,
  };
}

function emittedLevels(emit: ReturnType<typeof vi.fn>): ConsoleLevel[] {
  return emit.mock.calls
    .map(([event]) => event as AnyCapturedEvent)
    .filter((e): e is ConsoleCapturedEvent => e.type === 'console')
    .map((e) => e.level);
}

/**
 * Runs a full garbage collection through a `gc` that V8's flags expose to a new
 * context, then hides it again. A WeakRef keeps its target alive until the next
 * microtask checkpoint, which on the event loop comes when the microtask queue
 * drains at the end of the task that made or read it, so the collection runs in
 * a later task.
 */
async function collectGarbage(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  const exposed = 'gc' in globalThis;
  setFlagsFromString('--expose-gc');
  try {
    (runInNewContext('gc') as () => void)();
  } finally {
    if (!exposed) setFlagsFromString('--no-expose-gc');
  }
}

/**
 * Checks that `disposed` is dispose throwing `refused` itself. Each check's
 * message names what dispose did instead.
 */
function expectDisposeThrew(disposed: Outcome, refused: unknown): void {
  expect(disposed.threw, 'dispose returned without throwing').toBe(true);
  expect(
    Object.is(disposed.thrown, refused),
    `dispose threw ${describeThrown(disposed.thrown)}, which is not ${describeThrown(refused)} itself`
  ).toBe(true);
}

/**
 * Calls `run` and checks that it returned without throwing. The check's
 * message names what it threw, after `what`, as in `dispose threw …`.
 */
function expectReturned(what: string, run: () => void): void {
  const outcome = attempt(run);
  expect(outcome.threw, `${what} threw ${describeThrown(outcome.thrown)}`).toBe(false);
}

/**
 * Dispatches `event` on the window and checks that no listener threw. The
 * check's message names each value thrown.
 */
function expectDispatchedUnthrown(event: Event): void {
  const thrown = dispatchOnWindow(event);
  expect(thrown.length, `a listener threw ${thrown.map(describeThrown).join(', then ')}`).toBe(0);
}

/**
 * Installs the capture under a stand-in window, runs `between`, then disposes
 * it through `attempt`. It returns only a weak reference to the stand-in,
 * whether dispose threw and, if it did, what it threw, as text from
 * `describeThrown`, so nothing it returns reaches the install's scope.
 */
function disposeUnderStandIn(between: () => void): {
  standIn: WeakRef<object>;
  threw: boolean;
  thrown: string;
} {
  const standIn = new EventTarget();
  let dispose: () => void;
  vi.stubGlobal('window', standIn);
  try {
    dispose = installConsoleCapture(vi.fn());
  } finally {
    vi.unstubAllGlobals();
  }
  between();
  const disposed = attempt(dispose);
  return {
    standIn: new WeakRef(standIn),
    threw: disposed.threw,
    thrown: disposed.threw ? describeThrown(disposed.thrown) : '',
  };
}

describe('installConsoleCapture', () => {
  let original: Snapshot;
  type ConsoleMethod = (...data: unknown[]) => void;
  let spies: Record<keyof Snapshot, Mock<ConsoleMethod>>;

  beforeEach(() => {
    spies = {
      error: vi.fn<ConsoleMethod>(),
      warn: vi.fn<ConsoleMethod>(),
      debug: vi.fn<ConsoleMethod>(),
      log: vi.fn<ConsoleMethod>(),
      info: vi.fn<ConsoleMethod>(),
    };
    console.error = spies.error;
    console.warn = spies.warn;
    console.debug = spies.debug;
    console.log = spies.log;
    console.info = spies.info;
    original = snapshotConsole();
  });

  afterEach(() => {
    console.error = original.error;
    console.warn = original.warn;
    console.debug = original.debug;
    console.log = original.log;
    console.info = original.info;
  });

  /**
   * Runs `run` while the console's `warn` slot keeps what it holds and, at a
   * write, calls `atWrite` where one is given and, if that returns, throws
   * `refused`, so a cleanup that restores that slot throws there. It returns
   * what `run` returns. Afterwards the slot holds what it held before, writable
   * again.
   */
  const withWarnRefusingWrites = <T>(refused: unknown, run: () => T, atWrite?: () => void): T => {
    const held = console.warn;
    Object.defineProperty(console, 'warn', {
      get: () => held,
      set: () => {
        atWrite?.();
        throw refused;
      },
    });
    try {
      return run();
    } finally {
      Object.defineProperty(console, 'warn', { value: held, writable: true });
    }
  };

  it('defaults to capturing error + warn + unhandledrejection, ignoring debug/log/info', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit);

    console.error('boom');
    console.warn('careful');
    console.debug('quiet');
    console.log('chatty');
    console.info('fyi');

    expect(emittedLevels(emit).sort()).toEqual(['error', 'warn']);

    expectReturned('dispose', dispose);
  });

  it('captures every level when the full allow-list is passed', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      levels: new Set<ConsoleLevel>([
        'error',
        'warn',
        'debug',
        'info',
        'log',
        'unhandledrejection',
      ]),
    });

    console.error('e');
    console.warn('w');
    console.debug('d');
    console.log('l');
    console.info('i');

    expect(emittedLevels(emit).sort()).toEqual(['debug', 'error', 'info', 'log', 'warn']);

    expectReturned('dispose', dispose);
  });

  it('captures only the levels in a custom subset', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      levels: new Set<ConsoleLevel>(['error', 'debug']),
    });

    console.error('e');
    console.warn('w');
    console.debug('d');
    console.log('l');
    console.info('i');

    expect(emittedLevels(emit).sort()).toEqual(['debug', 'error']);

    expectReturned('dispose', dispose);
  });

  it('always forwards args to the original console method, even when emission is gated off', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      levels: new Set<ConsoleLevel>(['error']),
    });

    console.error('err-args', 1);
    console.warn('warn-args', 2);
    console.debug('debug-args', 3);
    console.log('log-args', 4);
    console.info('info-args', 5);

    expect(spies.error).toHaveBeenCalledWith('err-args', 1);
    expect(spies.warn).toHaveBeenCalledWith('warn-args', 2);
    expect(spies.debug).toHaveBeenCalledWith('debug-args', 3);
    expect(spies.log).toHaveBeenCalledWith('log-args', 4);
    expect(spies.info).toHaveBeenCalledWith('info-args', 5);

    expect(emittedLevels(emit)).toEqual(['error']);

    expectReturned('dispose', dispose);
  });

  it('restores the original console methods on dispose (reference equality)', () => {
    const emit = vi.fn();
    const before = snapshotConsole();

    expect(console.error).toBe(before.error);

    const dispose = installConsoleCapture(emit);

    expect(console.error).not.toBe(before.error);
    expect(console.warn).not.toBe(before.warn);
    expect(console.debug).not.toBe(before.debug);
    expect(console.log).not.toBe(before.log);
    expect(console.info).not.toBe(before.info);

    expectReturned('dispose', dispose);

    expect(console.error).toBe(before.error);
    expect(console.warn).toBe(before.warn);
    expect(console.debug).toBe(before.debug);
    expect(console.log).toBe(before.log);
    expect(console.info).toBe(before.info);
  });

  it.each([
    ['refuses to be replaced', true],
    ['ignores being replaced', false],
  ])('puts the levels before it back where one %s, and records nothing', (_how, refuses) => {
    const emit = vi.fn();
    const install = () => attempt(() => installConsoleCapture(emit));
    let installed: Outcome;
    let taken: typeof console.error | undefined;
    if (refuses) {
      installed = withWarnRefusingWrites(new TypeError('the write was refused'), install, () => {
        taken = console.error;
      });
      expect(taken, 'the level before it was not patched').not.toBe(spies.error);
    } else {
      Object.defineProperty(console, 'warn', {
        configurable: true,
        get: () => spies.warn,
        set: () => {},
      });
      installed = install();
      Object.defineProperty(console, 'warn', { value: spies.warn, writable: true });
    }
    expect(installed.threw, 'the install returned without throwing').toBe(true);
    expect(snapshotConsole()).toStrictEqual(original);
    console.error('after the failed install');
    taken?.('through a patch that the page took meanwhile');
    expect(emit).not.toHaveBeenCalled();

    // Once the page allows it, each call is recorded once.
    const dispose = installConsoleCapture(emit);
    console.error('after the second install');
    expect(emittedLevels(emit)).toEqual(['error']);
    expectReturned('dispose', dispose);
  });

  it('emits unhandledrejection events only when included in the allow-list', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      levels: new Set<ConsoleLevel>(['unhandledrejection']),
    });

    const evt = new Event('unhandledrejection') as Event & { reason?: unknown };
    Object.defineProperty(evt, 'reason', { value: new Error('async boom') });
    expectDispatchedUnthrown(evt);

    const levels = emittedLevels(emit);
    expect(levels).toContain('unhandledrejection');

    expectReturned('dispose', dispose);
  });

  it('does NOT emit unhandledrejection when omitted from the allow-list', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      levels: new Set<ConsoleLevel>(['error']),
    });

    const evt = new Event('unhandledrejection') as Event & { reason?: unknown };
    Object.defineProperty(evt, 'reason', { value: new Error('async boom') });
    expectDispatchedUnthrown(evt);

    expect(emittedLevels(emit)).not.toContain('unhandledrejection');

    expectReturned('dispose', dispose);
  });

  it('captures unhandledrejection by default (back-compat)', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit);

    const evt = new Event('unhandledrejection') as Event & { reason?: unknown };
    Object.defineProperty(evt, 'reason', { value: new Error('default boom') });
    expectDispatchedUnthrown(evt);

    expect(emittedLevels(emit)).toContain('unhandledrejection');

    expectReturned('dispose', dispose);
  });

  it('removes on dispose the unhandledrejection listener it added', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const ofRejections = (calls: unknown[][]) =>
      calls.filter(([type]) => type === 'unhandledrejection');
    try {
      const dispose = installConsoleCapture(vi.fn());
      const added = ofRejections(add.mock.calls);
      expect(added).toHaveLength(1);
      expect(ofRejections(remove.mock.calls)).toHaveLength(0);

      expectReturned('dispose', dispose);
      const removed = ofRejections(remove.mock.calls);
      expect(removed).toHaveLength(1);
      expect(removed[0][1]).toBe(added[0][1]);
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });

  it('disposes after the global window is gone, removing its listener from the window it was added to', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    try {
      const dispose = installConsoleCapture(vi.fn());
      vi.stubGlobal('window', undefined);
      try {
        expectReturned('dispose', dispose);
      } finally {
        vi.unstubAllGlobals();
      }
      expect(remove.mock.calls.filter(([type]) => type === 'unhandledrejection')).toHaveLength(1);
      expect(console.error).toBe(spies.error);
    } finally {
      remove.mockRestore();
    }
  });

  // In this environment the global window is the global object itself, so the
  // test above cannot tell the window the listener was added to from
  // `globalThis` or `self`. Here the install sees a stand-in as its window.
  it('removes its listener, once, from the window it was added to, which need not be the global object', () => {
    const standIn = new EventTarget();
    const add = vi.spyOn(standIn, 'addEventListener');
    const remove = vi.spyOn(standIn, 'removeEventListener');
    const ofRejections = (calls: unknown[][]) =>
      calls.filter(([type]) => type === 'unhandledrejection');
    let dispose: () => void;
    vi.stubGlobal('window', standIn);
    try {
      dispose = installConsoleCapture(vi.fn());
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal('window', undefined);
    try {
      expectReturned('dispose', dispose);
      // A second dispose has nothing left to remove.
      expectReturned('a second dispose', dispose);
    } finally {
      vi.unstubAllGlobals();
    }
    const added = ofRejections(add.mock.calls);
    const removed = ofRejections(remove.mock.calls);
    expect(added).toHaveLength(1);
    expect(removed).toHaveLength(1);
    expect(removed[0][1]).toBe(added[0][1]);
    expect(console.error).toBe(spies.error);
  });

  it('disposes without throwing once the window it was added to is torn down', () => {
    // Like the global object under vitest's jsdom environment, the stand-in
    // holds its window methods as own properties, which the teardown deletes.
    const target = new EventTarget();
    const standIn: Record<string, unknown> = {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    let dispose: () => void;
    vi.stubGlobal('window', standIn);
    try {
      dispose = installConsoleCapture(vi.fn());
    } finally {
      vi.unstubAllGlobals();
    }
    // As after vitest's jsdom teardown: the global window is gone, and the
    // window the listener was added to no longer has either method.
    delete standIn.addEventListener;
    delete standIn.removeEventListener;
    vi.stubGlobal('window', undefined);
    try {
      expectReturned('dispose', dispose);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(console.error).toBe(spies.error);
  });

  it.each([
    ['an error', new TypeError('the restore was refused')],
    ['undefined', undefined],
  ])(
    'removes its listener from the window it was added to when its cleanup throws partway (%s)',
    (_, refused: unknown) => {
      const standIn = new EventTarget();
      const add = vi.spyOn(standIn, 'addEventListener');
      const remove = vi.spyOn(standIn, 'removeEventListener');
      const ofRejections = (calls: unknown[][]) =>
        calls.filter(([type]) => type === 'unhandledrejection');
      let dispose: () => void;
      vi.stubGlobal('window', standIn);
      try {
        dispose = installConsoleCapture(vi.fn());
      } finally {
        vi.unstubAllGlobals();
      }
      // A console slot that still holds its patch and refuses a write makes the
      // cleanup throw at its restore, and what it threw is what dispose throws.
      const disposed = withWarnRefusingWrites(refused, () => attempt(dispose));
      expectDisposeThrew(disposed, refused);
      const added = ofRejections(add.mock.calls);
      const removed = ofRejections(remove.mock.calls);
      expect(added).toHaveLength(1);
      expect(removed).toHaveLength(1);
      expect(removed[0][1]).toBe(added[0][1]);
    }
  );

  it.each([
    ['an error', new TypeError('the restore was refused')],
    ['undefined', undefined],
  ])('throws what its restore threw when its removal throws too (%s)', (_, refused: unknown) => {
    const standIn = new EventTarget();
    const remove = vi.spyOn(standIn, 'removeEventListener').mockImplementation(() => {
      throw new Error('the removal was refused');
    });
    let dispose: () => void;
    vi.stubGlobal('window', standIn);
    try {
      dispose = installConsoleCapture(vi.fn());
    } finally {
      vi.unstubAllGlobals();
    }
    const disposed = withWarnRefusingWrites(refused, () => attempt(dispose));
    expectDisposeThrew(disposed, refused);
    expect(remove.mock.calls.filter(([type]) => type === 'unhandledrejection')).toHaveLength(1);
  });

  it.each([
    ['an error', new Error('the removal was refused')],
    ['undefined', undefined],
  ])('throws what its removal threw when only the removal throws (%s)', (_, refused: unknown) => {
    const standIn = new EventTarget();
    const remove = vi.spyOn(standIn, 'removeEventListener').mockImplementation(() => {
      throw refused;
    });
    let dispose: () => void;
    vi.stubGlobal('window', standIn);
    try {
      dispose = installConsoleCapture(vi.fn());
    } finally {
      vi.unstubAllGlobals();
    }
    expectDisposeThrew(attempt(dispose), refused);
    expect(remove.mock.calls.filter(([type]) => type === 'unhandledrejection')).toHaveLength(1);
    expect(snapshotConsole()).toStrictEqual(original);
  });

  it('records nothing logged while its cleanup runs, through a patch the cleanup left in place', () => {
    const standIn = new EventTarget();
    let debugUnrestored: boolean | undefined;
    vi.spyOn(standIn, 'removeEventListener').mockImplementation(() => {
      debugUnrestored = console.debug !== spies.debug;
      console.debug('logged during the removal');
    });
    const emit = vi.fn();
    let dispose: () => void;
    vi.stubGlobal('window', standIn);
    try {
      dispose = installConsoleCapture(emit, { levels: new Set(['debug']) });
    } finally {
      vi.unstubAllGlobals();
    }
    // The restore throws at `warn`, before it reaches `debug`, so the removal
    // logs through `debug`'s patch. The removal first notes whether `debug` is
    // restored, and the test checks that it was not: that holds only while the
    // restore visits `warn` before `debug`.
    const refused = new TypeError('the restore was refused');
    const disposed = withWarnRefusingWrites(refused, () => attempt(dispose));
    expectDisposeThrew(disposed, refused);
    expect(debugUnrestored).toBe(true);
    expect(spies.debug).toHaveBeenCalledWith('logged during the removal');
    expect(emit).not.toHaveBeenCalled();
  });

  it('records nothing logged while its restore runs, through a patch the restore has not reached', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, { levels: new Set(['debug']) });
    // The write to `warn`, which the restore makes before it reaches `debug`,
    // logs through `debug`'s patch and then refuses. It first notes whether
    // `debug` is restored, and the test checks that it was not: that holds
    // only while the restore visits `warn` before `debug`.
    let debugUnrestored: boolean | undefined;
    const refused = new TypeError('the restore was refused');
    const disposed = withWarnRefusingWrites(
      refused,
      () => attempt(dispose),
      () => {
        debugUnrestored = console.debug !== spies.debug;
        console.debug('logged during the restore');
      }
    );
    expectDisposeThrew(disposed, refused);
    expect(debugUnrestored).toBe(true);
    expect(spies.debug).toHaveBeenCalledWith('logged during the restore');
    expect(emit).not.toHaveBeenCalled();
  });

  // A wrapper put over a patch keeps the install's scope reachable after
  // dispose, so only a cleanup that drops the window lets it be collected. The
  // cleanup must leave the wrapper in its slot.
  it('leaves the window it was added to collectable once disposed, though a wrapper keeps its patch', async () => {
    let wrapper: typeof console.error | undefined;
    const { standIn, threw, thrown } = disposeUnderStandIn(() => {
      const patch = console.error;
      console.error = (...args: unknown[]) => patch(...args);
      wrapper = console.error;
    });
    expect(threw, `dispose threw ${thrown}`).toBe(false);
    expect(console.error, 'the cleanup replaced the wrapper').toBe(wrapper);
    await collectGarbage();
    expect(standIn.deref()).toBeUndefined();
  });

  it('leaves the window it was added to collectable when its cleanup throws partway', async () => {
    let result: ReturnType<typeof disposeUnderStandIn>;
    try {
      // A console slot that still holds its patch and can no longer be written
      // makes the cleanup throw at its restore. The slots after it keep their
      // patches, and with them the install's scope.
      result = disposeUnderStandIn(() => {
        Object.defineProperty(console, 'warn', { writable: false });
      });
    } finally {
      Object.defineProperty(console, 'warn', { value: spies.warn, writable: true });
    }
    expect(result.threw, 'dispose returned without throwing').toBe(true);
    await collectGarbage();
    expect(result.standIn.deref()).toBeUndefined();
  });

  it('an ignore predicate drops a matching call from the capture but still forwards it', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      ignore: (args) => args[0] === 'skip me',
    });

    console.error('skip me');
    console.error('keep me');

    expect(emit).toHaveBeenCalledTimes(1);
    expect(spies.error).toHaveBeenCalledWith('skip me');
    expect(spies.error).toHaveBeenCalledWith('keep me');

    expectReturned('dispose', dispose);
  });

  it('a throwing ignore predicate neither breaks the page console call nor drops the event', () => {
    const emit = vi.fn();
    const dispose = installConsoleCapture(emit, {
      ignore: () => {
        throw new Error('predicate exploded');
      },
    });

    expectReturned('console.error', () => console.error('page error'));
    // The page's real console still ran, and the call was recorded as not-ignored.
    expect(spies.error).toHaveBeenCalledWith('page error');
    expect(emittedLevels(emit)).toEqual(['error']);

    expectReturned('dispose', dispose);
  });
});

/**
 * Test fixture: a hand-driven Resource Timing, and responses as they come off the
 * network. jsdom reports no end of a body, and `new Response(…)` is a response the
 * page made itself, which `OpenBodies` does not count.
 */
import { vi } from 'vitest';

type Entry = { name: string; startTime: number; initiatorType: string };

const delivered = new Set<(entries: Entry[]) => void>();

class FakeObserver implements PerformanceObserver {
  static supportedEntryTypes = ['resource'];
  private readonly deliver: (entries: Entry[]) => void;
  constructor(callback: PerformanceObserverCallback) {
    this.deliver = (ended) => {
      const entries = ended.map((entry) => ({
        ...entry,
        duration: 0,
        entryType: 'resource',
        toJSON: () => entry,
      }));
      const list: PerformanceObserverEntryList = {
        getEntries: () => entries,
        getEntriesByName: (name) => entries.filter((entry) => entry.name === name),
        getEntriesByType: () => entries,
      };
      callback(list, this);
    };
  }
  takeRecords(): PerformanceEntryList {
    return [];
  }
  observe(): void {
    delivered.add(this.deliver);
  }
  disconnect(): void {
    delivered.delete(this.deliver);
  }
}

/** Undone by `vi.unstubAllGlobals()`. */
export function stubResourceTiming(): void {
  delivered.clear();
  vi.stubGlobal('PerformanceObserver', FakeObserver);
}

/** The browser says: the body of the request sent at `startTime` to `name` ended. */
export function bodyEnded(name: string, startTime: number, initiatorType = 'fetch'): void {
  for (const deliver of delivered) deliver([{ name, startTime, initiatorType }]);
}

/** A response off the network whose body the page is reading. */
export function networkResponse(
  url: string,
  { contentType = 'application/x-ndjson', bodyUsed = true, status = 200 } = {}
): Response {
  const response = new Response('', { status, headers: { 'content-type': contentType } });
  return Object.defineProperties(response, {
    url: { value: url },
    type: { value: 'basic' },
    bodyUsed: { value: bodyUsed, configurable: true },
  });
}

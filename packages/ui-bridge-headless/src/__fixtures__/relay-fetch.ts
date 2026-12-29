/**
 * A typed `fetch` fake for the launcher's registration poll: each call is
 * answered with a REAL `Response` (so `ok`, `status` and `json()` behave as the
 * platform's do), and the URL, headers and abort signal it carried are recorded.
 */
import { vi } from 'vitest';

/** One request the fake received: its URL, its headers as the caller spelled them, and its signal. */
export interface FetchCall {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal | null;
}

/** A JSON `Response` with `status` (so `ok` is `status` in 200-299). */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function urlOf(input: string | URL | Request): string {
  return input instanceof Request ? input.url : String(input);
}

/** `init.headers` as a record, keeping the caller's casing for a plain-object init. */
function headersOf(init: RequestInit | undefined): Record<string, string> {
  const headers = init?.headers;
  if (headers === undefined) return {};
  if (headers instanceof Headers || Array.isArray(headers)) {
    const out: Record<string, string> = {};
    new Headers(headers).forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  return { ...headers };
}

/**
 * A `fetch` that answers every call with `answer(call)`, and the calls it
 * received. Install it with `globalThis.fetch = fake.fetch`.
 */
export function fakeFetch(answer: (call: FetchCall) => Response) {
  const calls: FetchCall[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const call = { url: urlOf(input), headers: headersOf(init), signal: init?.signal };
    calls.push(call);
    return answer(call);
  });
  return { fetch, calls };
}

/** Spy on `stream.write`, swallowing what is written; the spy's calls are typed. */
export function silenceWrites(stream: NodeJS.WriteStream) {
  return vi.spyOn(stream, 'write').mockImplementation(() => true);
}

/** Everything `spy` saw written, one string per call. */
export function writtenBy(spy: ReturnType<typeof silenceWrites>): string[] {
  return spy.mock.calls.map((c) => String(c[0]));
}

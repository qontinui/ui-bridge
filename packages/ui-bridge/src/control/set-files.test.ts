/**
 * `setFiles` on both web doors: the HTTP executor
 * (`DefaultActionExecutor.executeAction`) and the relay
 * (`executeCommand('executeElementAction')`), which share `./set-files.ts`.
 *
 * jsdom has no `DataTransfer`, so `set-files-test-fixture.ts` installs one
 * whose `files` is a real jsdom `FileList`; `set-files.smoke.test.ts` drives
 * the verb in real Chromium with the browser's own. Every case runs on both
 * doors and is held to the same literals.
 *
 * What is pinned:
 *   - the bytes the page reads back are the bytes sent (base64 and `bytes`);
 *   - a file `<input>` gets its `files`, then one `input` and one `change`;
 *   - any other element gets `dragenter`, `dragover`, `drop` carrying the
 *     files, and the answer says whether the page accepted the drop;
 *   - a path in any spelling, and a missing payload, are refused before a
 *     single event is dispatched, with the input left as it was.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry } from '../core/registry';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { DefaultActionExecutor } from './action-executor';
import { fileBytes, installDataTransferFixture } from './set-files-test-fixture';
import { SET_FILES_REQUIRED_MESSAGE } from './set-files';
import type { SetFilesResult } from './types';

type Door = 'executor' | 'relay';
const DOORS: Door[] = ['executor', 'relay'];

interface Answer {
  success: boolean;
  error?: string;
  result?: unknown;
  failureDetails?: { errorCode?: string };
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

async function drive(
  door: Door,
  id: string,
  request: { action: string; params?: unknown; [key: string]: unknown }
): Promise<Answer> {
  const registry = getGlobalRegistry();
  const answer =
    door === 'executor'
      ? await new DefaultActionExecutor(registry).executeAction(
          id,
          request as Parameters<DefaultActionExecutor['executeAction']>[1]
        )
      : await executeCommand('executeElementAction', { id, request }, emptyBridge);
  return answer as Answer;
}

/** "Muster-Antrag (synthetisch)" as UTF-8, and its base64. */
const TEXT = 'Muster-Antrag (synthetisch)';
const TEXT_BYTES = new TextEncoder().encode(TEXT);
const TEXT_BASE64 = btoa(TEXT);

let restoreDataTransfer: () => void;
beforeAll(() => {
  restoreDataTransfer = installDataTransferFixture();
});
afterAll(() => restoreDataTransfer());

/** jsdom reports `offsetParent: null` for every node; the relay's visibility gate reads it. */
function visible<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  document.body.appendChild(el);
  return el;
}

let events: string[];
let listeners: AbortController;

beforeEach(() => {
  events = [];
  listeners = new AbortController();
});

afterEach(() => {
  listeners.abort();
  document.body.innerHTML = '';
  getGlobalRegistry().clear();
});

function fileInput(multiple = false): HTMLInputElement {
  const input = visible(document.createElement('input'));
  input.type = 'file';
  input.multiple = multiple;
  for (const type of ['input', 'change', 'dragenter', 'dragover', 'drop']) {
    input.addEventListener(type, () => events.push(type), { signal: listeners.signal });
  }
  getGlobalRegistry().registerElement('upload', input, { type: 'input', label: 'upload' });
  return input;
}

describe.each(DOORS)('setFiles on the %s door', (door) => {
  describe('on an <input type="file">', () => {
    it('sets the files from base64, the page reads the same bytes back, then one input and one change', async () => {
      const input = fileInput();
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        params: { files: [{ name: 'muster.txt', mimeType: 'text/plain', base64: TEXT_BASE64 }] },
      });
      expect(answer.error).toBeUndefined();
      expect(answer.success).toBe(true);
      expect(answer.result).toEqual({
        mode: 'input',
        files: [{ name: 'muster.txt', type: 'text/plain', size: TEXT_BYTES.length }],
      } satisfies SetFilesResult);
      expect(events).toEqual(['input', 'change']);
      expect(input.files?.length).toBe(1);
      const file = input.files?.[0] as File;
      expect(file.name).toBe('muster.txt');
      expect(file.type).toBe('text/plain');
      expect(Array.from(await fileBytes(file))).toEqual(Array.from(TEXT_BYTES));
    });

    it('takes `bytes` as integers 0-255, and the flat spelling with `files` at the request root', async () => {
      const input = fileInput();
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        files: [{ name: 'leer (synthetisch).bin', bytes: [0, 1, 254, 255] }],
      });
      expect(answer.error).toBeUndefined();
      expect(answer.success).toBe(true);
      const file = input.files?.[0] as File;
      expect(file.type).toBe('');
      expect(Array.from(await fileBytes(file))).toEqual([0, 1, 254, 255]);
    });

    it('takes an empty file: zero bytes are a payload', async () => {
      const input = fileInput();
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        params: { files: [{ name: 'leer.txt', base64: '' }] },
      });
      expect(answer.success).toBe(true);
      expect(input.files?.[0]?.size).toBe(0);
    });

    it('sets several files on a `multiple` input, in order', async () => {
      const input = fileInput(true);
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        params: {
          files: [
            { name: 'a.txt', base64: btoa('a') },
            { name: 'b.txt', base64: btoa('bb') },
          ],
        },
      });
      expect(answer.success).toBe(true);
      expect(Array.from(input.files ?? []).map((f) => [f.name, f.size])).toEqual([
        ['a.txt', 1],
        ['b.txt', 2],
      ]);
    });

    it.each([
      ['the hidden attribute', (el: HTMLInputElement) => el.setAttribute('hidden', '')],
      ['display: none', (el: HTMLInputElement) => (el.style.display = 'none')],
    ])(
      'sets the files on a file input hidden with %s (a styled upload button hides it)',
      async (_how, hide) => {
        const input = fileInput();
        hide(input);
        // jsdom's offsetParent for an unrendered node.
        Object.defineProperty(input, 'offsetParent', { configurable: true, get: () => null });
        const answer = await drive(door, 'upload', {
          action: 'setFiles',
          params: { files: [{ name: 'muster.txt', base64: TEXT_BASE64 }] },
        });
        expect(answer.error).toBeUndefined();
        expect(answer.success).toBe(true);
        expect(events).toEqual(['input', 'change']);
        expect(input.files?.[0]?.name).toBe('muster.txt');
      }
    );

    it('a custom setFiles handler on a hidden file input keeps the rendered gate: its effect is unknown', async () => {
      const input = fileInput();
      input.setAttribute('hidden', '');
      Object.defineProperty(input, 'offsetParent', { configurable: true, get: () => null });
      let ran = 0;
      getGlobalRegistry().registerElement('upload', input, {
        type: 'input',
        label: 'upload',
        customActions: { setFiles: { id: 'setFiles', handler: () => void (ran += 1) } },
      });
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        params: { files: [{ name: 'muster.txt', base64: TEXT_BASE64 }] },
      });
      expect(answer.success).toBe(false);
      expect(ran).toBe(0);
    });

    it('refuses several files on an input without `multiple`, and dispatches nothing', async () => {
      const input = fileInput(false);
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        params: {
          files: [
            { name: 'a.txt', base64: btoa('a') },
            { name: 'b.txt', base64: btoa('b') },
          ],
        },
      });
      expect(answer.success).toBe(false);
      expect(answer.error).toContain("has no 'multiple' attribute");
      expect(events).toEqual([]);
      expect(input.files?.length).toBe(0);
    });
  });

  describe('on any other element: a drop', () => {
    let effects: string[];
    beforeEach(() => {
      effects = [];
    });

    function dropZone(accepts: boolean): { zone: HTMLDivElement; received: File[][] } {
      const zone = visible(document.createElement('div'));
      const received: File[][] = [];
      for (const type of ['dragenter', 'dragover', 'drop']) {
        zone.addEventListener(
          type,
          (e) => {
            events.push(type);
            const transfer = (e as DragEvent).dataTransfer;
            if (type === 'drop') {
              received.push(Array.from(transfer?.files ?? []));
              effects.push(`${transfer?.effectAllowed}/${transfer?.dropEffect}`);
            }
            if (accepts && (type === 'dragover' || type === 'drop')) e.preventDefault();
          },
          { signal: listeners.signal }
        );
      }
      getGlobalRegistry().registerElement('zone', zone, { type: 'generic', label: 'zone' });
      return { zone, received };
    }

    it('dispatches dragenter, dragover and drop carrying the files; the drop handler reads the bytes sent', async () => {
      const { received } = dropZone(true);
      const answer = await drive(door, 'zone', {
        action: 'setFiles',
        params: {
          files: [{ name: 'muster.pdf', mimeType: 'application/pdf', base64: TEXT_BASE64 }],
        },
      });
      expect(answer.error).toBeUndefined();
      expect(answer.success).toBe(true);
      expect(events).toEqual(['dragenter', 'dragover', 'drop']);
      expect(answer.result).toEqual({
        mode: 'drop',
        files: [{ name: 'muster.pdf', type: 'application/pdf', size: TEXT_BYTES.length }],
        dragoverPrevented: true,
        dropPrevented: true,
      } satisfies SetFilesResult);
      expect(received).toHaveLength(1);
      expect(received[0].map((f) => f.name)).toEqual(['muster.pdf']);
      expect(Array.from(await fileBytes(received[0][0]))).toEqual(Array.from(TEXT_BYTES));
      // What an OS file drag carries, not a constructed DataTransfer's `none`.
      expect(effects).toEqual(['all/copy']);
    });

    it('a drop target that is not rendered is refused, as every other verb is', async () => {
      const { zone } = dropZone(true);
      zone.style.display = 'none';
      Object.defineProperty(zone, 'offsetParent', { configurable: true, get: () => null });
      const answer = await drive(door, 'zone', {
        action: 'setFiles',
        params: { files: [{ name: 'a.txt', base64: 'YQ==' }] },
      });
      expect(answer.success).toBe(false);
      expect(events).toEqual([]);
    });

    it('reports a page that accepted nothing: dragoverPrevented and dropPrevented false', async () => {
      dropZone(false);
      const answer = await drive(door, 'zone', {
        action: 'setFiles',
        params: { files: [{ name: 'muster.txt', base64: TEXT_BASE64 }] },
      });
      expect(answer.success).toBe(true);
      expect(answer.result).toMatchObject({
        mode: 'drop',
        dragoverPrevented: false,
        dropPrevented: false,
      });
    });
  });

  describe('refusals: a path or a missing payload, refused before any event', () => {
    const REFUSED: Array<[string, Record<string, unknown> | undefined, string]> = [
      ['no params at all', undefined, SET_FILES_REQUIRED_MESSAGE],
      ['no files', {}, SET_FILES_REQUIRED_MESSAGE],
      ['an empty files array', { files: [] }, SET_FILES_REQUIRED_MESSAGE],
      ['files as a path string', { files: 'C:/Muster/antrag.pdf' }, "'files' is a string"],
      [
        'a file entry that is a path string',
        { files: ['/tmp/antrag.pdf'] },
        'files[0] is a string',
      ],
      [
        'a `path` beside the files',
        { path: '/tmp/antrag.pdf', files: [{ name: 'a.txt', base64: 'YQ==' }] },
        "'path' is not read",
      ],
      ['a `path` in place of the files', { path: '/tmp/antrag.pdf' }, "'path' is not read"],
      ['a `url`', { url: 'https://example.invalid/a.pdf' }, "'url' is not read"],
      ['a `script`', { script: 'return 1' }, "'script' is not read"],
      [
        'a snake_case `file_path`',
        { file_path: '/tmp/a.txt', files: [{ name: 'a.txt', base64: 'YQ==' }] },
        "'file_path' is not read",
      ],
      ['a capitalised `Path`', { Path: '/tmp/a.txt' }, "'Path' is not read"],
      ['a `src`', { src: 'https://example.invalid/a.pdf' }, "'src' is not read"],
      [
        'a file entry carrying a path',
        { files: [{ name: 'a.txt', path: '/tmp/a.txt' }] },
        "files[0] carries 'path'",
      ],
      [
        'a name that is a path',
        { files: [{ name: '/tmp/a.txt', base64: 'YQ==' }] },
        'contains a path separator',
      ],
      [
        'a Windows path as the name',
        { files: [{ name: 'C:\\Muster\\a.txt', base64: 'YQ==' }] },
        'contains a path separator',
      ],
      ['a file entry with no bytes', { files: [{ name: 'a.txt' }] }, 'carries no bytes'],
      [
        'both base64 and bytes',
        { files: [{ name: 'a.txt', base64: 'YQ==', bytes: [97] }] },
        "both 'base64' and 'bytes'",
      ],
      [
        'base64 that is not base64',
        { files: [{ name: 'a.txt', base64: 'not base64!' }] },
        'is not base64',
      ],
      [
        'bytes out of range',
        { files: [{ name: 'a.txt', bytes: [256] }] },
        'is not an array of integers',
      ],
      ['no name', { files: [{ base64: 'YQ==' }] }, "non-empty string 'name'"],
    ];

    it.each(REFUSED)('%s', async (_name, params, message) => {
      const input = fileInput(true);
      const answer = await drive(door, 'upload', { action: 'setFiles', params });
      expect(answer.success).toBe(false);
      expect(answer.failureDetails?.errorCode).toBe('UB-ACTION-FAILED');
      expect(answer.error).toContain(message);
      expect(events).toEqual([]);
      expect(input.files?.length).toBe(0);
    });

    it('a runtime with no DataTransfer is refused, naming it', async () => {
      const g = globalThis as { DataTransfer?: unknown };
      const saved = g.DataTransfer;
      delete g.DataTransfer;
      try {
        const input = fileInput();
        const answer = await drive(door, 'upload', {
          action: 'setFiles',
          params: { files: [{ name: 'a.txt', base64: 'YQ==' }] },
        });
        expect(answer.success).toBe(false);
        expect(answer.error).toContain('DataTransfer');
        expect(events).toEqual([]);
        expect(input.files?.length).toBe(0);
      } finally {
        g.DataTransfer = saved;
      }
    });

    it('a natively disabled file input is refused', async () => {
      const input = fileInput();
      input.disabled = true;
      const answer = await drive(door, 'upload', {
        action: 'setFiles',
        params: { files: [{ name: 'a.txt', base64: 'YQ==' }] },
      });
      expect(answer.success).toBe(false);
      expect(events).toEqual([]);
      expect(input.files?.length).toBe(0);
    });
  });
});

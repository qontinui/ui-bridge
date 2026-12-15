/**
 * `setFiles`: hand files to the page as BYTES, on both web dispatchers.
 *
 * Shared by `DefaultActionExecutor` (`action-executor.ts`) and the relay's
 * `executeElementAction` (`react/commandHandlers.ts`), so one request gets one
 * answer whichever door it was driven through. Each door reads the outcome
 * VALUE: the executor throws its validation error from a refusal, the relay
 * returns its failure envelope.
 *
 * The verb takes file contents, never a path, a URL or a script: the SDK runs
 * in the page, which can read no file of the caller's and must not be told to
 * fetch one. A caller resolves its file to bytes on its own side and sends
 * `{ name, mimeType, base64 | bytes }`. A `files` that is a string, a file
 * entry that is a string, a path-like key (`path`, `url`, `script` …) or a name
 * carrying a path separator is refused before anything is dispatched.
 *
 * The files are built into a `DataTransfer`, because that is the one way a
 * page can be handed a `FileList` a real pick or drop would give it:
 *
 *   - on an `<input type="file">`, `input.files = dataTransfer.files`, then a
 *     bubbling, composed `input` and a bubbling `change`, as a user's pick
 *     fires them;
 *   - on any other element, `dragenter`, `dragover` and `drop`, each bubbling,
 *     cancelable and composed, carrying the `DataTransfer`, at the element's
 *     centre. A browser fires `drop` only when a `dragover` listener called
 *     `preventDefault()`; the SDK fires it either way and answers whether one
 *     did (`dragoverPrevented`), so a page that accepts nothing is reported,
 *     not hidden.
 *
 * A runtime with no `DataTransfer` constructor (jsdom) is refused with a
 * message saying so: there is no honest way to make a `FileList` there.
 */

import { sdkDispatch } from '../core/sdk-dispatch';
import type { SetFilesFile, SetFilesResult } from './types';

/** What {@link performSetFiles} answers: the result, or the refusal's message. */
export type SetFilesOutcome =
  | { readonly ok: true; readonly result: SetFilesResult }
  | { readonly ok: false; readonly message: string };

/** The message a request with no usable `files` is refused with. */
export const SET_FILES_REQUIRED_MESSAGE =
  "setFiles requires a 'files' array of { name, mimeType, base64 | bytes } entries: the bytes of each file, never a path.";

/**
 * Params keys that would name a file instead of carrying it, folded the way
 * {@link foldKey} folds a key: lowercase, with `_` and `-` dropped, so
 * `filePath`, `file_path` and `File-Path` are one key.
 */
const PATH_KEYS: ReadonlySet<string> = new Set([
  'path',
  'paths',
  'filepath',
  'filepaths',
  'file',
  'filename',
  'url',
  'urls',
  'uri',
  'src',
  'script',
]);

function foldKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/** The keys a file entry may carry. */
const FILE_KEYS: ReadonlySet<string> = new Set([
  'name',
  'mimeType',
  'base64',
  'bytes',
  'lastModified',
]);

/** Base64 as RFC 4648 writes it: the standard alphabet, padded to a multiple of 4. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined;
}

type FileReading = { ok: true; file: File } | { ok: false; message: string };

function decodeBase64(text: string): Uint8Array | undefined {
  if (!BASE64.test(text)) return undefined;
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function readBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (!Array.isArray(value)) return undefined;
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const byte = value[i];
    if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
      return undefined;
    }
    out[i] = byte;
  }
  return out;
}

/** One entry of `files`, as a `File`, or why it cannot be one. `index` names it. */
function readFile(entry: unknown, index: number): FileReading {
  const at = `setFiles: files[${index}]`;
  if (typeof entry === 'string') {
    return {
      ok: false,
      message: `${at} is a string. setFiles takes file bytes, never a path: send { name, mimeType, base64 }.`,
    };
  }
  if (!isRecord(entry)) {
    return { ok: false, message: `${at} is not an object. ${SET_FILES_REQUIRED_MESSAGE}` };
  }
  const extra = Object.keys(entry).filter((key) => !FILE_KEYS.has(key));
  if (extra.length > 0) {
    return {
      ok: false,
      message: `${at} carries ${extra.map((k) => `'${k}'`).join(', ')}. A file entry is { name, mimeType, base64 | bytes, lastModified }: the bytes of the file, never a path, a URL or a script.`,
    };
  }
  const { name, mimeType, lastModified } = entry as Partial<SetFilesFile>;
  if (typeof name !== 'string' || name.length === 0) {
    return { ok: false, message: `${at} needs a non-empty string 'name'.` };
  }
  if (name.includes('/') || name.includes('\\')) {
    return {
      ok: false,
      message: `${at}'s name contains a path separator. 'name' is the file's bare name, and the bytes travel in 'base64' or 'bytes'; setFiles never reads a path.`,
    };
  }
  if (mimeType !== undefined && typeof mimeType !== 'string') {
    return { ok: false, message: `${at}'s 'mimeType' must be a string.` };
  }
  if (lastModified !== undefined && !Number.isFinite(lastModified)) {
    return { ok: false, message: `${at}'s 'lastModified' must be a finite number.` };
  }
  const hasBase64 = own(entry, 'base64');
  const hasBytes = own(entry, 'bytes');
  if (hasBase64 === hasBytes) {
    return {
      ok: false,
      message: hasBase64
        ? `${at} carries both 'base64' and 'bytes'; send exactly one.`
        : `${at} carries no bytes: send 'base64' or 'bytes'.`,
    };
  }
  const bytes = hasBase64
    ? typeof entry.base64 === 'string'
      ? decodeBase64(entry.base64)
      : undefined
    : readBytes(entry.bytes);
  if (!bytes) {
    return {
      ok: false,
      message: hasBase64
        ? `${at}'s 'base64' is not base64 (the standard alphabet, padded to a multiple of 4).`
        : `${at}'s 'bytes' is not an array of integers 0-255.`,
    };
  }
  const init: FilePropertyBag = { type: mimeType ?? '' };
  if (lastModified !== undefined) init.lastModified = lastModified;
  // A copy into a fresh buffer: a `Uint8Array` view over a larger or shared
  // buffer is not a `BlobPart` every lib types accept, and the page must not
  // share memory with the caller's array.
  return { ok: true, file: new File([bytes.slice().buffer as ArrayBuffer], name, init) };
}

/** `params.files` as `File`s, or the refusal. Nothing is dispatched here. */
export function readSetFiles(
  params: Record<string, unknown> | undefined
): { ok: true; files: File[] } | { ok: false; message: string } {
  if (params !== undefined && !isRecord(params)) {
    return { ok: false, message: SET_FILES_REQUIRED_MESSAGE };
  }
  const named = Object.keys(params ?? {}).filter(
    (key) => PATH_KEYS.has(foldKey(key)) && own(params as Record<string, unknown>, key)
  );
  if (named.length > 0) {
    return {
      ok: false,
      message: `setFiles takes file bytes, never a path, a URL or a script: ${named.map((k) => `'${k}'`).join(', ')} is not read. ${SET_FILES_REQUIRED_MESSAGE}`,
    };
  }
  const files = params?.files;
  if (typeof files === 'string') {
    return {
      ok: false,
      message: `setFiles: 'files' is a string. setFiles takes file bytes, never a path: send [{ name, mimeType, base64 }].`,
    };
  }
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, message: SET_FILES_REQUIRED_MESSAGE };
  }
  const out: File[] = [];
  for (let i = 0; i < files.length; i++) {
    const reading = readFile(files[i], i);
    if (!reading.ok) return reading;
    out.push(reading.file);
  }
  return { ok: true, files: out };
}

/**
 * Whether `action` on `element` skips the "is it rendered" gate both doors
 * apply before dispatch: `setFiles` on an `<input type="file">`. A styled
 * upload control routinely hides its file input (`hidden`, `display: none`)
 * behind a button that calls `input.click()`; assigning `files` needs no
 * rendering, as Playwright's `setInputFiles` does not. A natively `disabled`
 * input is still refused, and a drop target is still gated.
 */
export function takesFilesUnrendered(element: Element, action: string, custom: boolean): boolean {
  // A custom `setFiles` handler the element registered runs instead of the
  // built-in, and its effect is unknown: it keeps the gate.
  return !custom && action === 'setFiles' && fileInput(element) !== undefined;
}

function fileInput(element: Element): HTMLInputElement | undefined {
  return element instanceof HTMLInputElement && element.type === 'file' ? element : undefined;
}

/** A plain `Event` given the `dataTransfer` a `DragEvent` would carry. */
function carrying(event: Event, transfer: DataTransfer): Event {
  Object.defineProperty(event, 'dataTransfer', { value: transfer, enumerable: true });
  return event;
}

function described(files: readonly File[]): SetFilesResult['files'] {
  return files.map((f) => ({ name: f.name, type: f.type, size: f.size }));
}

/**
 * Put `params.files` on `element`: set them on a file `<input>`, else drop
 * them on it. Every refusal is decided before the first event is dispatched.
 */
export function performSetFiles(
  element: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined
): SetFilesOutcome {
  const reading = readSetFiles(params);
  if (!reading.ok) return reading;
  const { files } = reading;
  if (typeof DataTransfer !== 'function') {
    return {
      ok: false,
      message:
        'setFiles needs the DataTransfer constructor, which this runtime does not have (a real browser does), so no FileList can be built here.',
    };
  }
  const input = fileInput(element);
  if (input && files.length > 1 && !input.multiple) {
    return {
      ok: false,
      message: `setFiles: this <input type="file"> takes one file (it has no 'multiple' attribute); ${files.length} were sent.`,
    };
  }
  const transfer = new DataTransfer();
  // What an OS file drag carries; a constructed one starts at `none`, which a
  // drop zone reading `effectAllowed` would refuse.
  transfer.effectAllowed = 'all';
  transfer.dropEffect = 'copy';
  for (const file of files) transfer.items.add(file);

  if (input) {
    sdkDispatch(() => {
      input.files = transfer.files;
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    return { ok: true, result: { mode: 'input', files: described(Array.from(input.files ?? [])) } };
  }

  const rect = element.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  const dragInit = { ...init, dataTransfer: transfer };
  // Each event is built with its literal type, in the dispatch call itself:
  // `sdk-dispatch.scan.test.ts` holds every MouseEvent-family construction to
  // that. Where there is no `DragEvent` (jsdom) a plain `Event` carries the
  // same `dataTransfer`. `dispatchEvent` answers false when a listener
  // cancelled the event.
  const hasDragEvent = typeof DragEvent === 'function';
  let dragoverPrevented = false;
  let dropPrevented = false;
  sdkDispatch(() => {
    element.dispatchEvent(
      hasDragEvent
        ? new DragEvent('dragenter', dragInit)
        : carrying(new Event('dragenter', init), transfer)
    );
    dragoverPrevented = !element.dispatchEvent(
      hasDragEvent
        ? new DragEvent('dragover', dragInit)
        : carrying(new Event('dragover', init), transfer)
    );
    dropPrevented = !element.dispatchEvent(
      hasDragEvent ? new DragEvent('drop', dragInit) : carrying(new Event('drop', init), transfer)
    );
  });
  return {
    ok: true,
    result: { mode: 'drop', files: described(files), dragoverPrevented, dropPrevented },
  };
}

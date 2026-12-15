/**
 * Test-only: a `DataTransfer` for jsdom, which has none.
 *
 * `setFiles` (`./set-files.ts`) builds its files into a `DataTransfer` and, on
 * a file `<input>`, assigns `input.files = transfer.files`. jsdom's `files`
 * setter takes only a REAL jsdom `FileList` (a WebIDL brand check), and jsdom
 * offers no public way to fill one. So this fixture takes an empty `FileList`
 * off a scratch file `<input>` and pushes each file's jsdom implementation
 * object into the list's own, read through the `impl` symbol every jsdom
 * wrapper carries. That is a jsdom internal, so it lives here, in a test
 * fixture, and never in the SDK: in a browser `new DataTransfer()` is real,
 * and `set-files.smoke.test.ts` drives the verb there.
 */

/** The jsdom implementation object behind a wrapper (`FileList`, `File`). */
function implOf(wrapper: object): unknown[] & object {
  const symbol = Object.getOwnPropertySymbols(wrapper).find((s) => s.description === 'impl');
  if (!symbol) throw new Error('set-files-test-fixture: not a jsdom wrapper (no impl symbol)');
  return (wrapper as Record<symbol, unknown[]>)[symbol];
}

/** A `DataTransfer` whose `files` is a real jsdom `FileList`. */
class FixtureDataTransfer {
  dropEffect = 'none';
  effectAllowed = 'all';
  private readonly added: File[] = [];
  readonly items = {
    add: (file: File): void => {
      this.added.push(file);
    },
    get length(): number {
      return 0;
    },
  };

  get types(): string[] {
    return this.added.length > 0 ? ['Files'] : [];
  }

  get files(): FileList {
    const scratch = document.createElement('input');
    scratch.type = 'file';
    const list = scratch.files as FileList;
    const impl = implOf(list);
    for (const file of this.added) impl.push(implOf(file));
    return list;
  }
}

/**
 * Install the fixture as the global `DataTransfer` when the runtime has none.
 * Returns the restore function; a runtime that has one is left as it is.
 */
export function installDataTransferFixture(): () => void {
  const g = globalThis as { DataTransfer?: unknown };
  if (typeof g.DataTransfer === 'function') return () => undefined;
  g.DataTransfer = FixtureDataTransfer;
  return () => {
    delete g.DataTransfer;
  };
}

/** The bytes of a `File`, read the way a page reads them. */
export function fileBytes(file: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

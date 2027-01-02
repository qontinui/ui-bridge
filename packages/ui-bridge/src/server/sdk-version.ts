/** Injected from package.json by tsup's and vitest's `define`. */
declare const __SDK_VERSION__: string;

/** The version of this package, as the server's discovery answers report it. */
export const SDK_VERSION: string =
  typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : 'unknown';

/**
 * Core modules the smoke app imports from core's SOURCE by a path the package
 * does not export: `fixture-server.ts` aliases `@qontinui/ui-bridge` onto
 * `packages/ui-bridge/src`, so esbuild resolves the path to the file itself.
 * The types are the published ones, re-exported from the public entry that
 * carries them.
 *
 * `@qontinui/ui-bridge/server` would also resolve, but its index pulls in the
 * Express and Next.js adapters, which do not bundle for a browser page.
 */
declare module '@qontinui/ui-bridge/server/websocket-handler' {
  export { UIBridgeWSHandler, type WebSocketLike } from '@qontinui/ui-bridge/server';
}

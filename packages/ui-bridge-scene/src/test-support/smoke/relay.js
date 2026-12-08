/**
 * The relay door for the smoke page: core's `executeCommand`, which no public
 * entry point exports. The fixture server bundles core from source
 * (`@qontinui/ui-bridge` aliased onto `packages/ui-bridge/src`), so this
 * module reaches it by its source path; `relay.d.ts` types it for the
 * package's typecheck, which resolves `@qontinui/ui-bridge` to the built
 * declarations instead.
 */
export { executeCommand } from '@qontinui/ui-bridge/react/commandHandlers';

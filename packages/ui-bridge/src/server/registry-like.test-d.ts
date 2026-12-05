/**
 * Type-level test: `createHandlers` accepts a real `UIBridgeRegistry` as its
 * `RegistryLike`, with no cast. Typechecked by `npm run typecheck` (tsconfig
 * includes `.test-d.ts`; vitest does not run it) — see
 * `core/redaction.brand.test-d.ts` for the mechanism.
 *
 * Three drifts kept it out, so every caller handing `createHandlers` the
 * registry it actually has needed a cast (`@qontinui/ui-bridge-scene` carried
 * one): `ControlSnapshot.activeRuns` was required while the registry's
 * `BridgeSnapshot` has none (runs are the workflow engine's), and `RegistryLike`
 * typed `getActiveStates` as `UIState[]` and `canExecuteTransition` as
 * `{ canExecute, reason? }` while the registry answers ids and a boolean. The
 * lines below fail the typecheck (TS2345 / TS2322) the day either side drifts
 * again.
 */

import { UIBridgeRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createHandlers, type RegistryLike } from './handlers';

declare const registry: UIBridgeRegistry;

void createHandlers(registry, createActionExecutor(registry), {});

const asRegistryLike: RegistryLike = registry;
void asRegistryLike;

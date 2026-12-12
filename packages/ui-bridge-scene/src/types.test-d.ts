/**
 * Type tests, checked by `tsc --noEmit` (the package's `typecheck`) and not
 * run by vitest: a registration issue is told apart by its `code`, a
 * `shared_object` issue always carries `ids`, `useGltfEntities` reports
 * refusals only, and an entity action without a `paramSchema` does not
 * compile (`registry/entity-param-schema.test.tsx` pins the runtime half).
 */
import { expectTypeOf } from 'vitest';
import type { GltfEntitiesResult } from './loaders/gltf-entities';
import type {
  SceneEntityAction,
  SceneRegistrationIssue,
  SceneRegistrationIssueCode,
  SceneRegistrationRefusal,
  SceneSharedObjectIssue,
} from './types';

expectTypeOf<GltfEntitiesResult['issues']>().toEqualTypeOf<readonly SceneRegistrationRefusal[]>();
expectTypeOf<
  Extract<SceneRegistrationIssue, { code: 'shared_object' }>
>().toEqualTypeOf<SceneSharedObjectIssue>();
expectTypeOf<SceneSharedObjectIssue['ids']>().toEqualTypeOf<string[]>();
expectTypeOf<SceneRegistrationIssueCode>().toEqualTypeOf<
  'duplicate_entity_id' | 'entity_cap_exceeded' | 'invalid_bridge_extras' | 'shared_object'
>();

// The type test: an entity action without a schema does not compile.
// @ts-expect-error -- `paramSchema` is required on SceneEntityAction.
const missingSchema: SceneEntityAction = { id: 'x', effect: 'read', handler: () => undefined };
void missingSchema;

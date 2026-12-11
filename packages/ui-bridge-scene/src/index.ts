/**
 * `@qontinui/ui-bridge-scene` — React Three Fiber worlds on the UI Bridge.
 *
 * The dev-only time control is NOT here: it is `@qontinui/ui-bridge-scene/dev`,
 * so a production bundle that imports only this entry carries none of it.
 */
export { SceneBridge, useSceneRuntime } from './react/SceneBridge';
export type { SceneBridgeProps } from './react/SceneBridge';
export { useSceneEntity } from './react/useSceneEntity';
export type { UseSceneEntityOptions } from './react/useSceneEntity';
export { useSceneBusy } from './react/useSceneBusy';
export { useGltfEntities } from './loaders/gltf-entities';
export type {
  GltfEntitiesOptions,
  GltfEntitiesResult,
  GltfEntityNode,
} from './loaders/gltf-entities';
export {
  SceneRuntime,
  entityElementId,
  sceneComponentId,
  toReading,
} from './registry/scene-runtime';
export type {
  EntityRegistration,
  Frameloop,
  SceneLoop,
  SceneRuntimeOptions,
  SceneView,
} from './registry/scene-runtime';
export { SceneActionRefusal } from './registry/refusal';
export { SCENE_ENTITY_STATE_MAX_KEYS, SCENE_ENTITY_STATE_MAX_STRING } from './types';
export type { SceneIdleStatus } from './registry/scene-idle';
export { SCENES_KEY } from './registry/runtimes';
export type {
  SceneExpectFailure,
  SceneExpectParams,
  SceneExpectPass,
  SceneExpectPredicate,
} from './registry/scene-expect';
export type { SceneCameraFrameParams, SceneCameraFrameResult } from './registry/camera-frame';
export type { SceneComponentAction } from './registry/runtimes';
export type { PickResult } from './geometry/picking';
export type { ScenePointerTarget } from './geometry/pointer-target';
export type {
  DomOcclusion,
  SceneActionEffect,
  SceneCameraProvenance,
  SceneDrawnAgreement,
  SceneDrawnHealth,
  SceneDrawnUnknownReason,
  SceneEntityAction,
  SceneEntityEntry,
  SceneEntityRegistration,
  SceneEntityState,
  SceneEntityStateEntry,
  SceneEntityValue,
  SceneEntry,
  SceneGpuHealth,
  SceneGpuReason,
  SceneHealth,
  SceneProvenance,
  SceneReadback,
  SceneReadbackReading,
  SceneReadbackRegion,
  SceneReadbackStability,
  SceneReadbackUnavailableReason,
  SceneRegistrationIssue,
  SceneRegistrationIssueCode,
  SceneRegistrationRefusal,
  SceneRegistrationRefusalCode,
  SceneSharedObjectIssue,
  SceneVisibility,
  SceneVisibilityMethod,
  SceneWorldClock,
  ScreenRect,
} from './types';

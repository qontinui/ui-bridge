/**
 * What a bridge under test reports, reduced to the fields the contract speaks
 * of. The real bridge, the ceiling stub and every degenerate bridge answer in
 * this one shape, so the comparator cannot tell them apart.
 */
import type { OracleCase, StateValue, Step, Vec3 } from '../case/schema';

export interface ObservedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ObservedEntity {
  id: string;
  elementId: string;
  kind: string;
  label: string;
  bounds: ObservedRect | null;
  visibility: string;
  occludedPct?: number;
  occludedBy?: string;
  enabled?: boolean;
  values?: Record<string, StateValue>;
  position: Vec3;
}

export interface ObservedCamera {
  position: Vec3;
  quaternion: [number, number, number, number];
  fov?: number;
}

export interface Observation {
  entities: ObservedEntity[];
  camera: ObservedCamera;
}

/** `entityId` is `undefined` when the bridge answered with no such field. */
export type PickAnswer = { entityId: string | null | undefined } | { refused: string };

export interface FrameAnswer {
  bounds?: ObservedRect | null;
  camera?: ObservedCamera;
  refused?: string;
}

export interface ActionReport {
  success: boolean;
  refused?: string;
  /** How many times the app's handler ran for this dispatch. */
  handlerCalls: number;
  /** Whether the response carried a predicted-versus-observed effect verdict. */
  fabricatedPrediction: boolean;
}

export interface BridgeSession {
  snapshot(): Promise<Observation>;
  pick(x: number, y: number): Promise<PickAnswer>;
  cameraSet(
    step: Extract<Step, { op: 'camera.set' }>
  ): Promise<{ camera?: ObservedCamera; refused?: string }>;
  cameraFrame(entity: string): Promise<FrameAnswer>;
  entityAction(step: Extract<Step, { op: 'entityAction' }>): Promise<ActionReport>;
  close(): Promise<void>;
}

export interface Bridge {
  name: string;
  open(c: OracleCase): Promise<BridgeSession>;
}

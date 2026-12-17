/**
 * Action executor — the context the executor modules share
 *
 * `DefaultActionExecutor` (`./action-executor`) builds one
 * {@link ExecutorContext} and hands it to the functions in
 * `./executor-find`, `./executor-element-action`, `./executor-element-verbs`
 * and `./executor-component-action`. Types only, so importing it adds no
 * module edge at run time (plan `2026-12-14-game-bridge-residue-followups`,
 * Phase 11a).
 */

import type { UIBridgeRegistry } from '../core/registry';
import type { SnapshotFreshness } from '../core/snapshot-signature';
import type { BrowserEventCapture } from '../debug/browser-capture';
import type { ErrorImpactAssessor } from '../debug/error-impact';
import type { CompositeIdleDetector } from '../idle/composite-idle';
import type { SemanticSnapshot } from '../ai/types';
import type { EffectVerifier } from './effect-verifier';
import type { SignatureLookup } from './effect-signatures';
import type { DiscoveryIds } from './executor-discovery-ids';

/** One executor's state, as the moved executor functions read it. */
export interface ExecutorContext {
  readonly registry: UIBridgeRegistry;
  readonly consoleCapture?: BrowserEventCapture;
  readonly impactAssessor?: ErrorImpactAssessor;
  /** The discovery cache and its dropped ids. */
  readonly discoveryIds: DiscoveryIds;
  /** Resolves an `EffectSignature` per (action, element) or component action. */
  readonly signatureRegistry: SignatureLookup;
  /** The idle detector a `waitAfter` runs on, read when an action starts. */
  getIdleDetector(): CompositeIdleDetector | null | undefined;
  /** Whether executor-wide effect verification is on. */
  isEffectVerificationEnabled(): boolean;
  /** The executor's lazily built effect verifier. */
  getEffectVerifier(): EffectVerifier;
  /** The semantic snapshot capture verification and prediction share. */
  captureSemanticSnapshot(): Promise<SemanticSnapshot>;
  /** Whether a caller-cited snapshot id still describes this UI. */
  checkSnapshotFreshness(citedSnapshotId: string): SnapshotFreshness;
}

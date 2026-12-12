/**
 * The real `@qontinui/ui-bridge/specs` functions, handed over as the module
 * shapes native's design handlers declare.
 *
 * Native reaches the SDK through an untyped CJS `require` and decides
 * availability by each function's presence; its declared module types are
 * deliberately looser than the SDK's own signatures, so the SDK namespace is
 * not statically assignable to them. `narrow` makes the same presence check
 * the handlers make at load time, throws when the workspace build does not
 * serve a function a test depends on, and then crosses that type boundary in
 * ONE explicit, marked cast — a presence check proves nothing about the
 * signatures, so it is not dressed up as a type predicate.
 */

import * as specs from '@qontinui/ui-bridge/specs';
import type {
  DesignCompareModule,
  QualityEvaluatorModule,
  StyleInferenceModule,
} from '../design-handlers';

/** Every member of `T`, marked `true` when the member is required. */
type ModuleShape<T> = { [K in keyof T]-?: boolean };

function servesModule<T>(value: unknown, shape: ModuleShape<T>): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(shape).every(([key, required]) => {
    const member: unknown = Reflect.get(value, key);
    return typeof member === 'function' || (!required && member === undefined);
  });
}

function narrow<T>(value: unknown, shape: ModuleShape<T>, name: string): T {
  if (!servesModule(value, shape)) {
    throw new Error(`@qontinui/ui-bridge/specs does not serve the ${name} functions`);
  }
  // type-boundary: native reaches the SDK through an untyped require; its module types are deliberately looser than the SDK's signatures
  return value as unknown as T;
}

const DESIGN_COMPARE: ModuleShape<DesignCompareModule> = {
  compareDesignSnapshots: true,
  toCompareSnapshot: true,
  answerDesignCompare: true,
  answerStyleFingerprint: true,
};

const QUALITY_EVALUATOR: ModuleShape<QualityEvaluatorModule> = {
  evaluateQuality: true,
  listContexts: true,
  parseEvaluateRequest: false,
  createBaseline: true,
  diffSnapshots: true,
};

const STYLE_INFERENCE: ModuleShape<StyleInferenceModule> = {
  buildStyleInventory: true,
  inferStyleGuideFromInventory: true,
  computeTokenDrift: true,
  parseInferBody: true,
  parseDriftBody: true,
  loadedGuideTokens: true,
};

/** The SDK's design-compare functions, as native's handlers take them. */
export function specsDesignCompare(): DesignCompareModule {
  return narrow(specs, DESIGN_COMPARE, 'design-compare');
}

/** The SDK's quality-evaluator functions, as native's handlers take them. */
export function specsQualityEvaluator(): QualityEvaluatorModule {
  return narrow(specs, QUALITY_EVALUATOR, 'quality-evaluator');
}

/** The SDK's style-inference functions, as native's handlers take them. */
export function specsStyleInference(): StyleInferenceModule {
  return narrow(specs, STYLE_INFERENCE, 'style-inference');
}

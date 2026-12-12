/**
 * The test type-escape census — a ratchet that only shrinks.
 *
 * Every test file in this package is type-checked (`test-type-gate.coverage.test.ts`
 * pins that), but a test that type-checks THROUGH an escape pins nothing about
 * the type it escapes: when the production type drifts, the cast keeps
 * compiling and the drift is invisible. This file counts those escapes in every
 * `src/**\/*.test.ts(x)` and `src/**\/*.test-d.ts` file — and every helper
 * module under a `__tests__/` or `__fixtures__/` directory — with the TypeScript
 * compiler API rather than a regex (so prose and string literals never count,
 * and an `any` written as `Array<any>` always does). Five categories:
 *
 * - `doubleCast` — an assertion whose operand is an assertion to `unknown`, in
 *   either spelling (`x as unknown as T`, `<T><unknown>x`), with parentheses,
 *   `!` and `satisfies` between them allowed;
 * - `any` — every `any` keyword node, in any type position;
 * - `directive` — a `@ts-expect-error` / `@ts-ignore` / `@ts-nocheck`
 *   directive comment, read the way tsc reads one: a `//` comment that BEGINS
 *   with the directive, or a block comment whose LAST line does (a directive on
 *   an earlier line of a multi-line block suppresses nothing, so it does not
 *   count); `@ts-nocheck` matches in any letter case, as tsc's pragma does, and
 *   is counted conservatively in a block comment too. Prose that mentions a
 *   directive does not count, and neither does JSX text that looks like a
 *   comment. `@ts-expect-error` in a `*.test-d.ts` file is
 *   EXEMPT: such a file exists to assert what does not compile, so each one
 *   there is the type assertion by construction (and an unused one fails
 *   `npm run typecheck` with TS2578). `@ts-ignore` and `@ts-nocheck` carry no
 *   such guarantee and count there too, as do double casts and `any`;
 * - `asNever` — an assertion to the `never` keyword (`x as never`, `<never>x`,
 *   `x as (never)`). `never` is assignable to every type, so it hides drift
 *   exactly as a double cast does; a double cast that ends in `never` counts
 *   once, as `doubleCast`;
 * - `partialCast` — a single assertion to a type REFERENCE (not `const`,
 *   `unknown` or `never`, and not a double cast) whose operand, parentheses
 *   unwrapped, is an object literal (`{ … } as DOMRect`) or an identifier whose
 *   nearest declaration in the same file — a parameter or variable — is
 *   annotated `Partial<…>`, `Pick<…>`, or an intersection holding one
 *   (`bridgeOf(parts: Pick<X, 'a'> & Partial<X>) { return parts as X; }`).
 *   Such a cast fakes a value that is missing required members (parentheses,
 *   `!` and `satisfies` around the operand are seen through). The rule is
 *   syntactic on purpose: a checker-backed "not assignable" rule would also
 *   count every legitimate DOM narrowing and need a `ts.Program` in a test.
 *
 * Each site counts ONCE. An assertion chain — an assertion plus every assertion
 * its operand reaches through parentheses, `!` and `satisfies`
 * (`(1 as never) as unknown as T`, `({ … } as Foo) as never`, `1 as any as never`)
 * — is one site, counted at its outermost assertion in its most severe
 * category: `doubleCast`, then `any` (an `any` that is a chain member's whole
 * target type), then `asNever`, then `partialCast`. An `any` nested inside a
 * target type (`x as Array<any>`) is its own `any` site.
 *
 * Each site is either UNMARKED (debt) or MARKED (a kept boundary). A site is
 * marked when a comment carrying `type-boundary: <reason>` (the reason must be
 * non-empty) sits on the site's first or last line, or anywhere in the
 * contiguous block of comment-only lines directly above the site's first line
 * — which includes the `-- <description>` of an `eslint-disable-next-line`
 * directive. A boundary is legitimate only where the test's SUBJECT is a value
 * the type forbids (a runtime-tolerance input, a deliberately forged brand, a
 * directive that is itself the type assertion). Convenience — "the fake is
 * missing members" — is never a boundary: write a typed builder instead
 * (`core/__fixtures__/`, `control/__fixtures__/`, `server/__fixtures__/`).
 *
 * The assertions:
 * - no file holds an unmarked `doubleCast`, `any` or `directive` — each is
 *   removed or is a marked boundary, so a new one is a red test;
 * - the unmarked `asNever` and `partialCast` counts per file EXACTLY equal
 *   `ESCAPE_BUDGET`. It is a ratchet: entries only go DOWN (or disappear) as
 *   fakes become typed builders, never up — a new `as never` or object-literal
 *   `as T` anywhere is a red test, and so is a removed one until its entry is
 *   lowered (so the ratchet tightens in the same edit that earns it);
 * - the marked counts per file EXACTLY equal `BOUNDARY_PINS`, so a new or moved
 *   boundary is a reviewed edit there and a removed one must be recorded;
 * - every file either literal names exists, and each walked root holds its
 *   minimum population and its named helper;
 * - no comment in a test file carries a `type-boundary:` with an empty reason.
 *
 * Keys are repo-relative (`packages/ui-bridge/src/…`).
 *
 * Plan `2026-12-07-ui-bridge-test-escape-census-to-zero` (Phase 1 armed it
 * with a per-file budget; Phases 2-5 drove that budget to zero and deleted it).
 * Plan `2026-12-10-ui-bridge-test-escape-census-counts-as-never-and-pins-boundaries-per-file`
 * Phase 1 added `asNever` / `partialCast` with a per-file `ESCAPE_BUDGET` and
 * replaced the package-wide boundary ceiling with per-file `BOUNDARY_PINS`.
 */

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored on this file (which sits in `packages/ui-bridge/src/`), not on the cwd.
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PACKAGE_DIR, '..', '..');

const CATEGORIES = ['doubleCast', 'any', 'directive', 'asNever', 'partialCast'] as const;
type Category = (typeof CATEGORIES)[number];
type Counts = Partial<Record<Category, number>>;
/** The categories held at zero unmarked; the other two are under `ESCAPE_BUDGET`. */
const ZERO_CATEGORIES = ['doubleCast', 'any', 'directive'] as const satisfies readonly Category[];
/** The categories the per-file `ESCAPE_BUDGET` ratchet holds. */
const BUDGET_CATEGORIES = ['asNever', 'partialCast'] as const satisfies readonly Category[];

/**
 * The roots the census walks, each with a floor just under its population at
 * the time of writing and one named helper that must be found — so a walk
 * regression that drops a directory of escape-free files is caught too.
 */
const ROOTS: readonly { root: string; minFiles: number; helper: string }[] = [
  {
    root: 'packages/ui-bridge/src',
    minFiles: 660,
    helper: 'packages/ui-bridge/src/server/__fixtures__/server-handlers.ts',
  },
];

/**
 * Marked (kept) boundaries per file, EXACTLY. A new or moved boundary is a
 * reviewed edit here; removing one lowers (or deletes) its entry here.
 */
const BOUNDARY_PINS: Record<string, Counts> = {
  'packages/ui-bridge/src/ai/__tests__/design-inspector.contrast-oklch.test.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/control/action-invocation.remediation.test.ts': { doubleCast: 7 },
  'packages/ui-bridge/src/control/component-effect-verification.phase5.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/control-batch.test.ts': { directive: 1 },
  'packages/ui-bridge/src/control/element-action-params.doors.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/control/failure-details.phase1.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/composed-tree.effective-opacity.test.ts': { directive: 1 },
  'packages/ui-bridge/src/core/find-filter.null-text.test.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/core/navigation-url.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/registry-enrichers.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/registry.snapshot-identity.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/injected/element-action-history.parity.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/injected/injected-case-fence.bootstrap.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/native/control/action-invocation.remediation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/native/react/__tests__/routePattern.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/react/commandHandlers.componentActionWhole.relay.test.ts': {
    doubleCast: 1,
  },
  'packages/ui-bridge/src/react/commandHandlers.designEvaluate.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/react/commandHandlers.semanticSearch.relay.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/__fixtures__/redis-relay-bus.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/effects-recent-route.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/element-projection.transports.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/handlers.phase1-2.test.ts': { directive: 2 },
  'packages/ui-bridge/src/server/page-health.observation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/page-keyboard-and-batch-read.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/recovery-attempt.verdict.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/relay-bus.redis.test.ts': { doubleCast: 2, directive: 1 },
  'packages/ui-bridge/src/server/standalone.robustness.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/design-compare.review-fixes-2.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/quality/consistency-metrics.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/quality/contrast.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/style-inference.review-fixes.test.ts': { doubleCast: 1 },
};

/**
 * Unmarked `asNever` / `partialCast` escapes per file, EXACTLY — a ratchet:
 * entries only go down or disappear, never up. A file with neither has no entry.
 */
const ESCAPE_BUDGET: Record<string, Counts> = {
  'packages/ui-bridge/src/ai/__tests__/design-tokens.test.ts': { asNever: 17, partialCast: 1 },
  'packages/ui-bridge/src/ai/assertion-failure-code.phase1.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/ai/assertions.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/ai/integration.test.ts': { partialCast: 4 },
  'packages/ui-bridge/src/ai/search-engine.redaction.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/ai/timeline.phase4.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/control/__tests__/effect-covered-by.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/action-executor.dead-end-failure.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/control/action-executor.forced-hover.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/action-executor.html5.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/action-executor.modifiers.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/action-executor.positioned-click.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/action-executor.redaction.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/action-executor.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/action-executor.unknown-action-hint.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/component-action.handler-error-code.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/control/component-capture.test.tsx': { asNever: 4, partialCast: 3 },
  'packages/ui-bridge/src/control/control-batch.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/effect-uncapped-containment.integration.test.ts': {
    partialCast: 1,
  },
  'packages/ui-bridge/src/control/find-media-arms.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/control/find-payload-custom-actions.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/media-override.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/scroll-test-fixture.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/scroll-visibility.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/text-visibility.transports.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/control/wait-for-clickable.interaction-blockers.test.ts': {
    asNever: 2,
    partialCast: 1,
  },
  'packages/ui-bridge/src/core/__fixtures__/geometry-pointer.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/__fixtures__/geometry-scene.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/__tests__/geometry-arming-fixture.ts': {
    asNever: 3,
    partialCast: 1,
  },
  'packages/ui-bridge/src/core/__tests__/registry.occlusion.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/composed-tree.effective-opacity.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/element-kind.naming.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/element-state.aria-busy.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/element-state.display-contents.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/element-state.parity.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/find-filter.hit-test-cost.test.ts': { asNever: 2, partialCast: 1 },
  'packages/ui-bridge/src/core/find-filter.test.ts': { asNever: 4, partialCast: 1 },
  'packages/ui-bridge/src/core/find-filter.visible-cost.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/geometry-arming.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/core/geometry-element.readers.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/geometry-element.test.ts': { asNever: 5 },
  'packages/ui-bridge/src/core/geometry-entity-state.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/inspector-panel.observers.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/media-redaction.paths.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/media-scrub.arming.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/core/param-gate.doors.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/redaction.brand.test-d.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/registry.snapshot-redaction.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/core/registry.stale-content.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/ctr/__tests__/ctr-integration.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/debug/captures/framework-overlays.explicit-role.test.ts': {
    partialCast: 1,
  },
  'packages/ui-bridge/src/debug/captures/hmr.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/debug/captures/resource-status.test.ts': { asNever: 2, partialCast: 1 },
  'packages/ui-bridge/src/debug/captures/retired-patch.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/debug/error-impact.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/debug/inspector.self-occlusion.test.tsx': { partialCast: 1 },
  'packages/ui-bridge/src/density/__tests__/core-followups.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/idle/__tests__/idle-visibility-collapse.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/injected/bootstrap.capture.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/injected/control-batch.arming.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/injected/control-batch.parity.test.ts': { asNever: 9, partialCast: 1 },
  'packages/ui-bridge/src/injected/element-action-history.parity.test.ts': {
    asNever: 3,
    partialCast: 2,
  },
  'packages/ui-bridge/src/injected/element-state-aria-busy.arming.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/injected/execute-element-action-payload.arming.test.ts': {
    partialCast: 1,
  },
  'packages/ui-bridge/src/injected/execute-with-diff-timeline.arming.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/injected/get-element.arming.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/injected/navigation-verbs.arming.test.tsx': { asNever: 1 },
  'packages/ui-bridge/src/injected/read-verbs.arming.test.ts': { partialCast: 5 },
  'packages/ui-bridge/src/injected/read-verbs.parity.test.ts': { asNever: 2, partialCast: 3 },
  'packages/ui-bridge/src/native/control/action-executor.unknown-action-hint.test.ts': {
    asNever: 1,
  },
  'packages/ui-bridge/src/native/control/action-invocation.remediation.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/native/core/registry.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/native/native-type-gate.followup.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/observation/observation.test.ts': { asNever: 8 },
  'packages/ui-bridge/src/react/__tests__/relay-into-listener.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/__tests__/useBuildIdWatcher.test.tsx': { partialCast: 1 },
  'packages/ui-bridge/src/react/__tests__/usePageContext.test.tsx': { partialCast: 2 },
  'packages/ui-bridge/src/react/__tests__/useRouteAwareness.test.tsx': { partialCast: 5 },
  'packages/ui-bridge/src/react/__tests__/useUIRelationship.test.tsx': { partialCast: 1 },
  'packages/ui-bridge/src/react/bbox-tracker.ownership.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/react/bbox-tracker.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/react/commandHandlers.assert.relay.test.ts': { asNever: 18 },
  'packages/ui-bridge/src/react/commandHandlers.attemptRecovery.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/commandHandlers.componentAction.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/commandHandlers.componentActionWhole.relay.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/react/commandHandlers.customActionPrecedence.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/react/commandHandlers.designCompare.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/react/commandHandlers.designInspect.test.ts': {
    asNever: 8,
    partialCast: 1,
  },
  'packages/ui-bridge/src/react/commandHandlers.executeWithDiff.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/react/commandHandlers.find.row-role.relay.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/react/commandHandlers.pageHealth.test.ts': { asNever: 1, partialCast: 2 },
  'packages/ui-bridge/src/react/commandHandlers.positioned-click.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/react/commandHandlers.semanticSearch.relay.test.ts': { asNever: 6 },
  'packages/ui-bridge/src/react/commandHandlers.waitOptions.relay.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/react/history-commands.test.ts': { partialCast: 4 },
  'packages/ui-bridge/src/react/media-find.relay.arming.test.tsx': { asNever: 4 },
  'packages/ui-bridge/src/recording/interaction-interceptor.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/relay/relay-client.tab-key.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/render-log/dom-capture.element-state.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/server/command-relay.local-delivery.followups.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/command-relay.parked-slot.test.ts': { asNever: 7 },
  'packages/ui-bridge/src/server/command-relay.redelivery.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/component-action-effect.phase4.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/component-action-predict-route.phase6.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/component-action-timeout.wire.test.ts': { asNever: 10 },
  'packages/ui-bridge/src/server/component-action-wire-shape.test.ts': { asNever: 5 },
  'packages/ui-bridge/src/server/dom-fallback.discovery-cost.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/dom-fallback.visible.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/element-projection.transports.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/express.body-limit.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/handlers.action-request-passthrough.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/handlers.capture-feed.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/handlers.capture-unavailable.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/handlers.click-by-text.positioned.test.ts': {
    asNever: 2,
    partialCast: 1,
  },
  'packages/ui-bridge/src/server/handlers.control-elements-row-role.test.ts': { asNever: 5 },
  'packages/ui-bridge/src/server/handlers.cross-realm.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/handlers.element-state-parity.arming.test.ts': {
    asNever: 1,
    partialCast: 1,
  },
  'packages/ui-bridge/src/server/handlers.execute-with-diff-timeline.test.ts': {
    asNever: 6,
    partialCast: 1,
  },
  'packages/ui-bridge/src/server/handlers.execute-with-diff-verdict.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/handlers.geometry.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/handlers.inner-failure-envelope.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/handlers.phase1-2.test.ts': { asNever: 11 },
  'packages/ui-bridge/src/server/handlers.readvalue.redaction.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/handlers.registry-label.redaction.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/handlers.semantic-search-role.test.ts': { asNever: 6 },
  'packages/ui-bridge/src/server/handlers.snapshot-disabled-filter.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/handlers.state-styles-validation.test.ts': { asNever: 10 },
  'packages/ui-bridge/src/server/handlers.style-inference-audit.test.ts': {
    asNever: 6,
    partialCast: 1,
  },
  'packages/ui-bridge/src/server/handlers.style-inference-nodom.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/handlers.thrown-codes.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/handlers.wait-options.route.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/handlers.waitForElementRegistered.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/nextjs.command-unknown.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/nextjs.context-arg-scoping.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/server/nextjs.heartbeat-fleet-registered.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/nextjs.malformed-body.test.ts': { asNever: 1, partialCast: 1 },
  'packages/ui-bridge/src/server/nextjs.named-helpers.scoping.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/nextjs.node-construct.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/server/nextjs.visibility-body.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/page-health.observation.test.ts': { asNever: 18 },
  'packages/ui-bridge/src/server/page-keyboard-and-batch-read.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/recovery-attempt.iter4.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/server/recovery-attempt.phase3.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/recovery-attempt.verdict.test.ts': { asNever: 34, partialCast: 1 },
  'packages/ui-bridge/src/server/redaction-surface.guard-reach.test.ts': { asNever: 7 },
  'packages/ui-bridge/src/server/relay-bus.redaction.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/relay-handlers.context-arg-scoping.test.ts': { asNever: 9 },
  'packages/ui-bridge/src/server/relay-handlers.control-batch.test.ts': { partialCast: 2 },
  'packages/ui-bridge/src/server/relay-handlers.get-element-state.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/relay-handlers.get-element.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/server/relay-handlers.inner-failure-envelope.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/relay-handlers.instrument-unavailable.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/relay-handlers.iter3.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/relay-handlers.live-reads.test.ts': { asNever: 28 },
  'packages/ui-bridge/src/server/relay-handlers.malformed-snapshot.test.ts': { asNever: 7 },
  'packages/ui-bridge/src/server/relay-handlers.media-override-budget.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/relay-handlers.no-result-timeout.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/relay-handlers.per-user-scoping.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/relay-handlers.relay-destroyed.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/relay-handlers.relay-with-fallback.test.ts': { asNever: 9 },
  'packages/ui-bridge/src/server/relay-handlers.snapshot-cache-reads.test.ts': { asNever: 17 },
  'packages/ui-bridge/src/server/relay-handlers.visibility-refresh.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/server/relay-instrument-unavailable.e2e.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/relay-per-tab-routing.test.ts': { asNever: 16 },
  'packages/ui-bridge/src/server/relay-transport-scoping.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/reserved-caller.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/route-argument-alignment.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/route-arguments.in-process.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/route-scoping.test.ts': { asNever: 6 },
  'packages/ui-bridge/src/server/spawn-headless.test.ts': { asNever: 11 },
  'packages/ui-bridge/src/server/standalone.robustness.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/stream-lease.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/visible-verdict.effective-opacity.test.ts': {
    asNever: 2,
    partialCast: 1,
  },
  'packages/ui-bridge/src/server/visible-verdict.find-by-text-and-wait.test.ts': {
    asNever: 9,
    partialCast: 1,
  },
  'packages/ui-bridge/src/server/window-scope.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/specs/__tests__/design-compare.review-fixes-2.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/specs/__tests__/design-compare.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/specs/__tests__/quality-contexts.data-dense.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/quality-metrics.custom-properties.test.ts': {
    partialCast: 1,
  },
  'packages/ui-bridge/src/specs/__tests__/quality-metrics.test.ts': { asNever: 5 },
  'packages/ui-bridge/src/specs/__tests__/request-parsers.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/specs/design-audit-core.test.ts': { partialCast: 1 },
};

interface FileCensus {
  unmarked: Counts;
  marked: Counts;
  /** 1-based lines of comments whose `type-boundary:` carries no reason. */
  emptyMarkers: number[];
}

// The suppression patterns are tsc's own (`commentDirectiveRegExSingleLine` /
// `commentDirectiveRegExMultiLine` in the scanner): no trailing word boundary,
// because tsc honours `// @ts-ignorefoo` too.
const LINE_DIRECTIVE = /^\/\/\/?\s*@ts-(?:expect-error|ignore)/;
const BLOCK_LAST_LINE_DIRECTIVE = /^(?:\/|\*)*\s*@ts-(?:expect-error|ignore)/;
/**
 * `@ts-nocheck` is a pragma: tsc reads its name up to whitespace or a colon
 * (`[^\s:]+`) and compares it case-insensitively, so the name must end there.
 * tsc honours it only in a `//` comment; the block form is counted too, conservatively.
 */
const NOCHECK = /^(?:\/\/\/?|\/\*+)[ \t]*@ts-nocheck(?=[\s:]|\*\/|$)/i;
/** The one directive a type test needs: TS2578 makes an unused one a compile error. */
const EXPECT_ERROR = /@ts-expect-error/;

/**
 * The suppression directive a comment carries, if any. A `//` comment counts
 * when it begins with one; a block comment counts only when its LAST line does
 * (after trimming leading whitespace), which is the only line tsc reads.
 */
function directiveOf(commentText: string): string | undefined {
  const nocheck = NOCHECK.exec(commentText);
  if (nocheck) return nocheck[0];
  if (!commentText.startsWith('/*')) return LINE_DIRECTIVE.exec(commentText)?.[0];
  const lines = commentText.split(/\r\n|\n|\r|\u2028|\u2029/);
  return BLOCK_LAST_LINE_DIRECTIVE.exec(lines[lines.length - 1].trimStart())?.[0];
}
const MARKER = /type-boundary:(.*)/g;

/** Whether a comment's text carries a marker, and whether any marker in it is empty. */
function readMarkers(commentText: string): { valid: boolean; empty: boolean } {
  let valid = false;
  let empty = false;
  for (const match of commentText.matchAll(MARKER)) {
    const reason = (match[1] ?? '').replace(/\*+\/\s*$/, '').trim();
    if (reason.length > 0) valid = true;
    else empty = true;
  }
  return { valid, empty };
}

function bump(counts: Counts, category: Category): void {
  counts[category] = (counts[category] ?? 0) + 1;
}

/** Censuses one file's source text. `isTypeTest` exempts `@ts-expect-error` directives only. */
function censusOf(fileName: string, text: string, isTypeTest: boolean): FileCensus {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const lineOf = (pos: number) => source.getLineAndCharacterOfPosition(pos).line;

  // Every comment in the file, found as the leading/trailing trivia of every
  // token (so comment-like text inside strings and templates is never mistaken
  // for one). JSX text is not trivia, but the trivia scanner reads it as if it
  // were, so any range starting inside a JsxText node is dropped below.
  const comments = new Map<number, { pos: number; end: number; text: string }>();
  const jsxText: { pos: number; end: number }[] = [];
  const collect = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) {
      if (!comments.has(r.pos)) {
        comments.set(r.pos, { pos: r.pos, end: r.end, text: text.slice(r.pos, r.end) });
      }
    }
  };
  const visitTokens = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push({ pos: node.getFullStart(), end: node.getEnd() });
      return;
    }
    const children = node.getChildren(source);
    if (children.length === 0) {
      collect(ts.getLeadingCommentRanges(text, node.getFullStart()));
      collect(ts.getTrailingCommentRanges(text, node.getEnd()));
      return;
    }
    for (const child of children) visitTokens(child);
  };
  visitTokens(source);
  collect(ts.getLeadingCommentRanges(text, source.endOfFileToken.getFullStart()));
  for (const [pos] of comments) {
    if (jsxText.some((j) => pos >= j.pos && pos < j.end)) comments.delete(pos);
  }

  // Per line: the comments touching it, and whether it holds nothing but comment.
  const lineStarts = source.getLineStarts();
  const commentsOnLine: { text: string }[][] = lineStarts.map(() => []);
  const covered = new Uint8Array(text.length);
  for (const c of comments.values()) {
    covered.fill(1, c.pos, c.end);
    for (let line = lineOf(c.pos); line <= lineOf(Math.max(c.pos, c.end - 1)); line++) {
      commentsOnLine[line].push(c);
    }
  }
  const commentOnly = lineStarts.map((start, line) => {
    const end = line + 1 < lineStarts.length ? lineStarts[line + 1] : text.length;
    let sawComment = false;
    for (let i = start; i < end; i++) {
      if (covered[i]) sawComment = true;
      else if (!/\s/.test(text[i])) return false;
    }
    return sawComment;
  });
  const lineMarked = (line: number) => commentsOnLine[line].some((c) => readMarkers(c.text).valid);

  const isMarked = (firstLine: number, lastLine: number): boolean => {
    if (lineMarked(firstLine) || lineMarked(lastLine)) return true;
    for (let line = firstLine - 1; line >= 0 && commentOnly[line]; line--) {
      if (lineMarked(line)) return true;
    }
    return false;
  };

  const census: FileCensus = { unmarked: {}, marked: {}, emptyMarkers: [] };
  const record = (category: Category, firstLine: number, lastLine: number) =>
    bump(isMarked(firstLine, lastLine) ? census.marked : census.unmarked, category);

  // Wrappers that leave the value's static type as written: parentheses, `!`
  // and `satisfies` between the two assertions do not stop it being a double cast.
  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
      ? unwrap(e.expression)
      : e;
  // Both assertion spellings: `x as T` and `<T>x`.
  const isAssertion = (e: ts.Node): e is ts.AsExpression | ts.TypeAssertion =>
    ts.isAsExpression(e) || ts.isTypeAssertionExpression(e);

  const unwrapType = (t: ts.TypeNode): ts.TypeNode =>
    ts.isParenthesizedTypeNode(t) ? unwrapType(t.type) : t;

  // `Partial<…>`, `Pick<…>`, or an intersection holding one.
  const isPartialType = (t: ts.TypeNode): boolean => {
    const u = unwrapType(t);
    if (ts.isIntersectionTypeNode(u)) return u.types.some(isPartialType);
    return (
      ts.isTypeReferenceNode(u) &&
      ts.isIdentifier(u.typeName) &&
      (u.typeName.text === 'Partial' || u.typeName.text === 'Pick')
    );
  };
  // The type annotation of the nearest declaration of `name` in scope, read
  // syntactically: a parameter of an enclosing function, or a variable declared
  // in an enclosing block / the source file.
  const declaredTypeOf = (id: ts.Identifier): ts.TypeNode | undefined => {
    const name = id.text;
    for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
      if (ts.isFunctionLike(n)) {
        const param = n.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name);
        if (param) return param.type;
      }
      // A `catch (name)` binding shadows every outer one.
      if (
        ts.isCatchClause(n) &&
        n.variableDeclaration &&
        ts.isIdentifier(n.variableDeclaration.name) &&
        n.variableDeclaration.name.text === name
      ) {
        return n.variableDeclaration.type;
      }
      // A switch's lexical scope is its whole CaseBlock: a binding declared in
      // one clause is visible (and shadows) in every sibling clause.
      const scopeStatements: readonly ts.Statement[] | undefined =
        ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n)
          ? n.statements
          : ts.isCaseBlock(n)
            ? n.clauses.flatMap((c) => [...c.statements])
            : undefined;
      if (scopeStatements) {
        for (const statement of scopeStatements) {
          if (!ts.isVariableStatement(statement)) continue;
          const decl = statement.declarationList.declarations.find(
            (d) => ts.isIdentifier(d.name) && d.name.text === name
          );
          if (decl) return decl.type;
        }
      }
    }
    return undefined;
  };
  const isPartialFake = (node: ts.AsExpression | ts.TypeAssertion): boolean => {
    const target = unwrapType(node.type);
    if (!ts.isTypeReferenceNode(target)) return false;
    if (ts.isIdentifier(target.typeName) && target.typeName.text === 'const') return false;
    // The same wrappers a double cast sees through: parentheses, `!`, `satisfies`.
    const operand = unwrap(node.expression);
    if (ts.isObjectLiteralExpression(operand)) return true;
    if (!ts.isIdentifier(operand)) return false;
    const declared = declaredTypeOf(operand);
    return declared !== undefined && isPartialType(declared);
  };

  // An assertion CHAIN — an assertion and every assertion its operand reaches
  // through the wrappers (`(x as A)! as B`) — counts ONCE, in its most severe
  // category, at its outermost assertion. Pre-order visiting meets the head
  // first; its members (and an `any` that IS a member's target type) are then
  // skipped where the walk meets them again.
  const SEVERITY: readonly Category[] = ['doubleCast', 'any', 'asNever', 'partialCast'];
  const chained = new Set<ts.Node>();
  const categoryOf = (m: ts.AsExpression | ts.TypeAssertion): Category | undefined => {
    const inner = unwrap(m.expression);
    if (isAssertion(inner) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) return 'doubleCast';
    const target = unwrapType(m.type).kind;
    if (target === ts.SyntaxKind.AnyKeyword) return 'any';
    if (target === ts.SyntaxKind.NeverKeyword) return 'asNever';
    return isPartialFake(m) ? 'partialCast' : undefined;
  };

  const visit = (node: ts.Node) => {
    if (isAssertion(node) && !chained.has(node)) {
      const found = new Set<Category>();
      for (let m: ts.Expression = node; isAssertion(m); m = unwrap(m.expression)) {
        chained.add(m);
        const target = unwrapType(m.type);
        if (target.kind === ts.SyntaxKind.AnyKeyword) chained.add(target);
        const category = categoryOf(m);
        if (category) found.add(category);
      }
      const category = SEVERITY.find((c) => found.has(c));
      if (category) record(category, lineOf(node.getStart(source)), lineOf(node.getEnd()));
    } else if (node.kind === ts.SyntaxKind.AnyKeyword && !chained.has(node)) {
      const line = lineOf(node.getStart(source));
      record('any', line, line);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  for (const c of comments.values()) {
    const markers = readMarkers(c.text);
    if (markers.empty) census.emptyMarkers.push(lineOf(c.pos) + 1);
    const directive = directiveOf(c.text);
    if (directive && !(isTypeTest && EXPECT_ERROR.test(directive))) {
      const line = lineOf(c.pos);
      record('directive', line, line);
    }
  }
  census.emptyMarkers.sort((a, b) => a - b);
  return census;
}

/**
 * Every test-only TypeScript file under `dir`, repo-relative with `/`: each
 * `*.test.ts(x)` / `*.test-d.ts`, every `.ts(x)` helper module inside a
 * `__tests__/` or `__fixtures__/` directory, the vitest setup file
 * (`test-setup.ts`) and any `*-test-fixture.ts(x)` beside the code (shared
 * builders and seams are test code too, and an escape moved into one is still
 * an escape).
 */
function testFiles(dir: string, inTestDir = false): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(
        ...testFiles(full, inTestDir || entry.name === '__tests__' || entry.name === '__fixtures__')
      );
    } else if (
      /\.test\.tsx?$|\.test-d\.ts$|^test-setup\.tsx?$|-test-fixture\.tsx?$/.test(entry.name) ||
      (inTestDir && /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts'))
    ) {
      out.push(relative(REPO_ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

/** The counts of `categories` in `counts`, omitting zeros (so `{}` means none). */
function pick(counts: Counts, categories: readonly Category[]): Counts {
  const out: Counts = {};
  for (const c of categories) if (counts[c]) out[c] = counts[c];
  return out;
}

describe('the census walker counts what it names', () => {
  it('counts a double cast, an any and a directive, and none of their prose', () => {
    const text = [
      "// prose: 'as unknown as' and @ts-ignore and any are words here",
      "const s = 'x as unknown as T; any';",
      'const a = (1 as unknown) as string;',
      'const b: Array<any> = [];',
      '// @ts-expect-error a real directive',
      'const c: number = "no";',
      '/* @ts-ignore */',
      '/* @ts-ignore on the first line of a multi-line block suppresses nothing',
      ' */',
      'const n = 0;',
      '/*',
      ' * @ts-expect-error on a middle line suppresses nothing either',
      ' */',
      'const m = 0;',
      '// @ts-ignorefoo tsc honours this spelling too',
      '/*',
      ' * explanation first',
      ' * @ts-expect-error tsc honours a directive on the last line */',
      'const d: number = "no";',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1, any: 1, directive: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts the other assertion spellings and wrappers as double casts', () => {
    const text = [
      'const a = <string>(<unknown>1);',
      'const b = <string>(1 as unknown);',
      'const c = (1 as unknown)! as string;',
      'const d = (1 as unknown satisfies unknown) as string;',
      'const e = 1 as unknown;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('does not read JSX text as a comment, but still reads comments inside JSX', () => {
    const text = [
      'const a = <div>// @ts-ignore is text here</div>;',
      'const b = <p>/* type-boundary: text, not a marker */ {1 as unknown as string}</p>;',
      'const c = <div>{/* @ts-ignore a real comment in an expression container */}</div>;',
      'const d = <div /* @ts-ignore a real comment between attributes */ id="x" />;',
    ].join('\n');
    expect(censusOf('probe.test.tsx', text, false)).toEqual({
      unmarked: { doubleCast: 1, directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('exempts only @ts-expect-error in a *.test-d.ts file; casts, any and other directives count', () => {
    const text = [
      '// @ts-nocheck',
      '// @ts-expect-error assertion',
      'const a: any = 1 as unknown as string;',
      '// @ts-ignore',
      'const b: number = "no";',
    ].join('\n');
    expect(censusOf('probe.test-d.ts', text, true)).toEqual({
      unmarked: { doubleCast: 1, any: 1, directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts @ts-nocheck whole and in any letter case, in either comment form', () => {
    const text = [
      '// @TS-NOCHECK',
      '/* @ts-nocheck */',
      '// @ts-nocheckfoo is another pragma name',
      '// @ts-nocheck-x is another pragma name',
      '// @ts-nocheck. is another pragma name too (tsc reads the name up to whitespace or a colon)',
      '// @TS-IGNORE suppresses nothing: tsc reads suppressions case-sensitively',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('honours a same-line marker, a marker in the comment block above, and an eslint description', () => {
    const text = [
      'const a = 1 as unknown as string; // type-boundary: the subject is a wrong-typed input',
      '// first line of the block',
      '// type-boundary: a forged brand is the subject',
      '// last line of the block',
      'const b = 2 as unknown as string;',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any -- type-boundary: untyped bundle',
      'const c: any = 3;',
      '// type-boundary: a blank line breaks the block',
      '',
      'const d = 4 as unknown as string;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1 },
      marked: { doubleCast: 2, any: 1 },
      emptyMarkers: [],
    });
  });

  it('treats an empty reason as no marker and reports it', () => {
    const text = ['// type-boundary:', 'const a = 1 as unknown as string;'].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1 },
      marked: {},
      emptyMarkers: [1],
    });
  });
  it('counts an assertion to never in every spelling, and a double cast to never once', () => {
    const text = [
      'const a = 1 as never;',
      'const b = <never>1;',
      'const c = (1 as never);',
      'const d = 1 as (never);',
      'const e = 1 as unknown as never;',
      'const f = 1 as never; // type-boundary: the subject is an impossible value',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { asNever: 4, doubleCast: 1 },
      marked: { asNever: 1 },
      emptyMarkers: [],
    });
  });

  it('counts a partial fake: an object literal or a Partial/Pick-typed value cast to a type reference', () => {
    const text = [
      'interface X { registry: number; a: string; b: string }',
      "function bridgeOf(parts: Pick<X, 'registry'> & Partial<X>): X {",
      '  return parts as X;',
      '}',
      'const r = ({ x: 1 }) as Foo;',
      'const s = <Foo>{ x: 1 };',
      'const p: Partial<X> = {};',
      'const q = p as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('does not count a typed builder, `as const`, a full-typed value, or a non-reference target', () => {
    const text = [
      'const ctx = makeUIBridgeContextValue({ registry });',
      'const k = { a: 1 } as const;',
      'const full: X = make();',
      'const y = full as Y;',
      'const z = { a: 1 } as unknown;',
      'const w = { a: 1 } as { a: number };',
      "const el = document.querySelector('input') as HTMLInputElement;",
      'function f(parts: X) { return parts as Y; }',
      'function g(parts: Partial<X>) { const parts2 = parts; return parts2 as X; }',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: {},
      marked: {},
      emptyMarkers: [],
    });
  });

  it('sees through `!` and `satisfies` around a partial fake', () => {
    const text = [
      'const r = ({ x: 1 } satisfies Partial<X>) as X;',
      'const p: Partial<X> = {};',
      'const q = p! as X;',
      'const t = (p satisfies Partial<X>)! as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 3 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('a catch binding shadows an outer Partial one, and a switch CaseBlock is one scope', () => {
    const text = [
      'const p: Partial<X> = {};',
      'try { f(); } catch (p) { const y = p as Y; }',
      'switch (k) {',
      '  case 1:',
      '    const c: Partial<X> = {};',
      '    use(c as X);',
      '    break;',
      '  default:',
      '    const d: Pick<X, "a"> = { a: 1 };',
      '    use(d as X);',
      '}',
      'switch (j) {',
      '  case 1:',
      '    const s: Partial<X> = {};',
      '    break;',
      '  case 2:',
      '    use(s as X);',
      '}',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 3 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts an assertion chain once, in its most severe category', () => {
    const text = [
      'const a = 1 as any as never;',
      'const b = ({ x: 1 } as Foo) as never;',
      'const c = (1 as never) as unknown as T;',
      'const d = ({ x: 1 } as Foo)! as Bar;',
      'const e = 1 as Array<any>;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { any: 2, asNever: 1, doubleCast: 1, partialCast: 1 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('reads the nearest declaration: an inner full-typed binding shadows an outer Partial one', () => {
    const text = [
      'const v: Partial<X> = {};',
      'function f() {',
      '  const v: X = make();',
      '  return v as Y;',
      '}',
      'const w = v as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 1 },
      marked: {},
      emptyMarkers: [],
    });
  });
});

describe('the test type-escape census', () => {
  const files = ROOTS.flatMap(({ root }) => testFiles(join(REPO_ROOT, root))).sort();
  const census = new Map(
    files.map((file) => [
      file,
      censusOf(file, readFileSync(join(REPO_ROOT, file), 'utf8'), file.endsWith('.test-d.ts')),
    ])
  );

  // Per root: a floor just under its population, and its named helper. Beyond
  // that, one file from each arm of the walk beyond `*.test.*`, so dropping an
  // arm is caught even when the floor still holds.
  it('walks the whole population of every root', () => {
    for (const { root, minFiles, helper } of ROOTS) {
      const inRoot = files.filter((f) => f.startsWith(`${root}/`));
      expect(inRoot.length, root).toBeGreaterThanOrEqual(minFiles);
      expect(inRoot, root).toContain(helper);
    }
    for (const helper of [
      'packages/ui-bridge/src/react/__tests__/scan-wait.ts',
      'packages/ui-bridge/src/test-setup.ts',
      'packages/ui-bridge/src/control/scroll-test-fixture.ts',
    ]) {
      expect(files).toContain(helper);
    }
  });

  it('no file holds an unmarked double cast, any or directive', () => {
    const unmarked: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const zero = pick(c.unmarked, ZERO_CATEGORIES);
      if (Object.keys(zero).length > 0) unmarked[file] = zero;
    }
    // A failure names each file and category. Remove the escape — or, when the
    // test's subject is a value the type forbids, mark it with
    // "type-boundary: <reason>" and add it to BOUNDARY_PINS in the same edit.
    expect(unmarked).toEqual({});
  });

  it('unmarked as-never and partial casts per file equal ESCAPE_BUDGET', () => {
    const measured: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const budgeted = pick(c.unmarked, BUDGET_CATEGORIES);
      if (Object.keys(budgeted).length > 0) measured[file] = budgeted;
    }
    // A file over its entry gained an escape: replace it with a typed builder.
    // A file under its entry lost one: lower (or delete) the entry — the
    // budget only ever goes down.
    expect(measured).toEqual(ESCAPE_BUDGET);
  });

  it('marked boundaries per file equal BOUNDARY_PINS', () => {
    const measured: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const marked = pick(c.marked, CATEGORIES);
      if (Object.keys(marked).length > 0) measured[file] = marked;
    }
    expect(measured).toEqual(BOUNDARY_PINS);
  });

  it('every file ESCAPE_BUDGET and BOUNDARY_PINS name exists', () => {
    const missing = [...Object.keys(ESCAPE_BUDGET), ...Object.keys(BOUNDARY_PINS)].filter(
      (file) => !existsSync(join(REPO_ROOT, file))
    );
    expect(missing).toEqual([]);
  });

  it('no type-boundary marker has an empty reason', () => {
    const empty = [...census].flatMap(([file, c]) =>
      c.emptyMarkers.map((line) => `${file}:${line}: "type-boundary:" with no reason`)
    );
    expect(empty).toEqual([]);
  });
});

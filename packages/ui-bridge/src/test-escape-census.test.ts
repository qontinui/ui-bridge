/**
 * The test type-escape census — a ratchet that only shrinks.
 *
 * Every test file in this package is type-checked (`test-type-gate.coverage.test.ts`
 * pins that), but a test that type-checks THROUGH an escape pins nothing about
 * the type it escapes: when the production type drifts, the cast keeps
 * compiling and the drift is invisible. This file counts those escapes in every
 * `src/**\/*.test.ts(x)` and `src/**\/*.test-d.ts` file, with the TypeScript
 * compiler API rather than a regex (so prose and string literals never count,
 * and an `any` written as `Array<any>` always does). Three categories:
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
 *   such guarantee and count there too, as do double casts and `any`.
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
 * - every file's unmarked counts EXACTLY equal its `ESCAPE_BUDGET` entry, so a
 *   new escape is a red test and a removed one must be recorded here;
 * - the budget's total is at most `UNMARKED_CEILING`;
 * - the marked count per category is at most `BOUNDARY_CEILING`;
 * - every file named in `ESCAPE_BUDGET` exists;
 * - no comment in a test file carries a `type-boundary:` with an empty reason.
 *
 * Plan `2026-12-07-ui-bridge-test-escape-census-to-zero` (Phase 1 arms it;
 * later phases shrink it to zero).
 */

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored on this file (which sits in `src/`), not on the cwd.
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CATEGORIES = ['doubleCast', 'any', 'directive'] as const;
type Category = (typeof CATEGORIES)[number];
type Counts = Partial<Record<Category, number>>;

/**
 * Unmarked escapes per test file. FROZEN: an entry only ever shrinks, and an
 * entry (or a category inside one) that reaches zero is DELETED. A new escape
 * is never budgeted here — remove it, or, if it is a genuine boundary, mark it
 * with `type-boundary: <reason>` (and raise `BOUNDARY_CEILING` in the same
 * reviewed edit).
 */
const ESCAPE_BUDGET: Record<string, Counts> = {
  'src/control/__tests__/component-action-signature.phase5.test.ts': { doubleCast: 1 },
  'src/control/__tests__/effect-covered-by.test.ts': { doubleCast: 3 },
  'src/control/__tests__/explicit-role-reads.test.ts': { doubleCast: 1 },
  'src/control/action-executor.forced-hover.test.ts': { doubleCast: 3, any: 1 },
  'src/control/action-executor.geometry.test.ts': { doubleCast: 1 },
  'src/control/action-executor.redaction.test.ts': { doubleCast: 1 },
  'src/control/action-executor.test.ts': { doubleCast: 5 },
  'src/control/action-invocation.remediation.test.ts': { doubleCast: 7 },
  'src/control/actionVocabulary.test.ts': { doubleCast: 1 },
  'src/control/component-capture.test.tsx': { doubleCast: 1 },
  'src/control/component-effect-verification.phase5.test.ts': { doubleCast: 1 },
  'src/control/control-batch.test.ts': { directive: 1 },
  'src/control/effect-uncapped-containment.integration.test.ts': { doubleCast: 2 },
  'src/control/extract-react-state.test.ts': { doubleCast: 2 },
  'src/control/failure-details.phase1.test.ts': { doubleCast: 4 },
  'src/control/find-media-arms.test.ts': { doubleCast: 2 },
  'src/control/find-payload-custom-actions.test.ts': { doubleCast: 15 },
  'src/control/find-payload-mount-identity.test.ts': { doubleCast: 1 },
  'src/control/forced-hover.smoke.test.ts': { doubleCast: 6, any: 1 },
  'src/control/forced-hover.test.ts': { doubleCast: 2 },
  'src/control/media-override.test.ts': { doubleCast: 1 },
  'src/control/scroll-visibility.test.ts': { doubleCast: 1 },
  'src/control/text-visibility.arming.test.ts': { doubleCast: 1 },
  'src/control/text-visibility.test.ts': { doubleCast: 4 },
  'src/control/value-mutation.test.ts': { doubleCast: 2 },
  'src/core/__tests__/a11y.interaction-blockers.test.ts': { doubleCast: 2 },
  'src/core/__tests__/page-canvas.test.ts': { doubleCast: 1 },
  'src/core/composed-tree.effective-opacity.test.ts': { directive: 1 },
  'src/core/element-actions.test.ts': { doubleCast: 1, any: 1 },
  'src/core/element-kind.naming.test.ts': { doubleCast: 2 },
  'src/core/element-kind.oracle.test.ts': { doubleCast: 3 },
  'src/core/element-projection.smoke.test.ts': { any: 1 },
  'src/core/element-projection.test.ts': { doubleCast: 2 },
  'src/core/find-filter.hit-test-cost.test.ts': { doubleCast: 1 },
  'src/core/find-filter.media.test.ts': { doubleCast: 1 },
  'src/core/find-filter.null-text.test.ts': { doubleCast: 2 },
  'src/core/find-filter.row-role.test.ts': { doubleCast: 1 },
  'src/core/find-filter.test.ts': { doubleCast: 4 },
  'src/core/find-filter.text-oracle.redaction.test.ts': { doubleCast: 1 },
  'src/core/geometry-element.readers.test.ts': { doubleCast: 3 },
  'src/core/geometry-entity-state.test.ts': { doubleCast: 3 },
  'src/core/inspector-panel.observers.test.ts': { doubleCast: 1 },
  'src/core/key-events.legacy-keycode.test.ts': { doubleCast: 1 },
  'src/core/media-capture.boundary-below.redaction.test.ts': { doubleCast: 2 },
  'src/core/media-redaction.paths.test.ts': { doubleCast: 3 },
  'src/core/media-scrub.arming.test.ts': { doubleCast: 1 },
  'src/core/navigation-url.test.ts': { doubleCast: 50 },
  'src/core/param-gate.doors.test.ts': { doubleCast: 1 },
  'src/core/registry-enrichers.test.ts': { doubleCast: 6 },
  'src/core/registry.canonical-shape.test.ts': { doubleCast: 2 },
  'src/core/registry.snapshot-identity.test.ts': { doubleCast: 1 },
  'src/core/sdk-diagnostics.test.ts': { doubleCast: 2 },
  'src/core/snapshot-signature.test.ts': { doubleCast: 1 },
  'src/core/websocket-client.componentAction.test.ts': { doubleCast: 1 },
  'src/debug/browser-capture.test.ts': { doubleCast: 4 },
  'src/debug/captures/hmr.test.ts': { doubleCast: 1 },
  'src/debug/captures/resource-status.arming.test.ts': { doubleCast: 1 },
  'src/debug/captures/resource-status.test.ts': { doubleCast: 8 },
  'src/debug/captures/retired-patch.test.ts': { doubleCast: 9 },
  'src/debug/network-chain.test.ts': { any: 3 },
  'src/density-snapshot.smoke.test.ts': { any: 1 },
  'src/density/__tests__/capture-from-snapshot.test.ts': { doubleCast: 1 },
  'src/density/__tests__/core-followups.test.ts': { doubleCast: 1 },
  'src/density/__tests__/phase4-followups.test.ts': { doubleCast: 1 },
  'src/density/__tests__/structure.test.ts': { doubleCast: 1 },
  'src/idle/__tests__/idle-visibility-collapse.test.ts': { doubleCast: 1 },
  'src/injected/bootstrap.capture.test.ts': { doubleCast: 10 },
  'src/injected/control-batch.parity.test.ts': { doubleCast: 1 },
  'src/injected/element-action-history.parity.test.ts': { doubleCast: 3 },
  'src/injected/get-element.arming.test.ts': { doubleCast: 1 },
  'src/injected/injected-case-fence.bootstrap.test.ts': { doubleCast: 4 },
  'src/injected/injected-case-fence.test.ts': { doubleCast: 3 },
  'src/injected/media-seed.arming.test.ts': { doubleCast: 2 },
  'src/injected/navigation-verbs.arming.test.tsx': { doubleCast: 6 },
  'src/injected/read-verbs.parity.test.ts': { doubleCast: 4 },
  'src/injected/seed-registry.fade-in.smoke.test.ts': { doubleCast: 2 },
  'src/injected/seed-registry.test.ts': { doubleCast: 2 },
  'src/modal/__tests__/modal-detector.test.ts': { directive: 1 },
  'src/native/control/action-invocation.remediation.test.ts': { doubleCast: 1 },
  'src/native/react/__tests__/routePattern.test.ts': { doubleCast: 1 },
  'src/native/react/useUIComponent.unregister-at-commit.test.tsx': { doubleCast: 1 },
  'src/native/react/useUIElement.latest-at-commit.test.tsx': { doubleCast: 1 },
  'src/native/react/useUIElement.unregister-at-commit.test.tsx': { doubleCast: 1 },
  'src/react/UIBridgeProviderInit.version.test.ts': { doubleCast: 6 },
  'src/react/__tests__/ir-primitives.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/routePatternFromParams.test.ts': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.ancestor-opacity.test.tsx': { doubleCast: 5 },
  'src/react/__tests__/useAutoRegister.content-dropped.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.content-duplicates.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.explicit-role.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.geometry-holder.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.hidden-route.test.tsx': { doubleCast: 2 },
  'src/react/__tests__/useAutoRegister.media.test.tsx': { doubleCast: 3 },
  'src/react/__tests__/useAutoRegister.redaction.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.registered-id.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.rescan.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.route-change-reset.test.tsx': { doubleCast: 2 },
  'src/react/__tests__/useAutoRegister.route-change.test.tsx': { doubleCast: 4 },
  'src/react/__tests__/useAutoRegister.skip-link.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.stray-tracker.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useAutoRegister.visibility-collapse.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useBuildIdWatcher.test.tsx': { doubleCast: 21 },
  'src/react/__tests__/useKeyboardShortcuts.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/usePageContext.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useRouteAwareness.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useRouteAwareness.unmatched.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useUIComponent.unregister-at-commit.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useUIElement.custom-action-latest.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useUIElement.slot-id-ownership.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useUIElement.unregister-at-commit.test.tsx': { doubleCast: 2 },
  'src/react/__tests__/useUIRelationship.test.tsx': { doubleCast: 1 },
  'src/react/__tests__/useUndoRedo.test.tsx': { doubleCast: 2 },
  'src/react/bbox-tracker.ownership.test.ts': { doubleCast: 2 },
  'src/react/commandHandlers.assert.relay.test.ts': { doubleCast: 2 },
  'src/react/commandHandlers.componentActionWhole.relay.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.componentCapture.test.tsx': { doubleCast: 1 },
  'src/react/commandHandlers.designCompare.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.designEvaluate.test.ts': { doubleCast: 4 },
  'src/react/commandHandlers.designInspect.test.ts': { doubleCast: 2 },
  'src/react/commandHandlers.executeWithDiff.test.ts': { doubleCast: 6 },
  'src/react/commandHandlers.geometry.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.networkStubs.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.pageHealth.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.pageNavigate.test.ts': { doubleCast: 5, any: 1 },
  'src/react/commandHandlers.semanticSearch.relay.test.ts': { doubleCast: 3 },
  'src/react/commandHandlers.snapshot.test.ts': { doubleCast: 4 },
  'src/react/commandHandlers.staleSnapshot.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.styleInference.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.undoRelay.test.ts': { doubleCast: 1 },
  'src/react/commandHandlers.valueMutation.test.ts': { doubleCast: 3 },
  'src/react/media-capture.test.ts': { doubleCast: 3 },
  'src/react/media-provider.arming.test.tsx': { doubleCast: 2 },
  'src/react/useCommandRelay.authHeader.test.ts': { doubleCast: 2, any: 2 },
  'src/react/useCommandRelay.registrationMetadata.test.ts': { doubleCast: 1, any: 2 },
  'src/react/useUIComponent.declarationFreshness.test.tsx': { doubleCast: 1 },
  'src/recording/interaction-interceptor.test.ts': { doubleCast: 1 },
  'src/recording/passive-capture.test.ts': { doubleCast: 3 },
  'src/recording/session-manager.test.ts': { doubleCast: 1 },
  'src/relay/relay-client.heartbeat-bounds.test.ts': { doubleCast: 3 },
  'src/relay/relay-client.heartbeat-pacing.test.ts': { doubleCast: 1 },
  'src/relay/relay-client.ownership-refusal.test.ts': { doubleCast: 3 },
  'src/relay/relay-client.ping-heartbeat.test.ts': { doubleCast: 3 },
  'src/relay/relay-client.reconnect-hysteresis.test.ts': { doubleCast: 3 },
  'src/relay/relay-client.result-post.test.ts': { doubleCast: 2 },
  'src/relay/relay-client.stream-lifecycle.test.ts': { doubleCast: 3 },
  'src/relay/relay-client.tab-key.test.ts': { doubleCast: 1 },
  'src/relay/result-post.test.ts': { doubleCast: 18 },
  'src/scout-integration.test.ts': { doubleCast: 2 },
  'src/server/caller-identity.probes.test.ts': { doubleCast: 1 },
  'src/server/capabilities-listing.test.ts': { doubleCast: 1 },
  'src/server/command-relay.destroy.test.ts': { doubleCast: 7 },
  'src/server/command-relay.local-delivery.followups.test.ts': { doubleCast: 1 },
  'src/server/command-relay.parked-slot.test.ts': { doubleCast: 3 },
  'src/server/command-relay.tab-reported-failure.test.ts': { doubleCast: 1 },
  'src/server/component-action-timeout.wire.test.ts': { doubleCast: 5 },
  'src/server/dom-fallback.disabled-parity.test.ts': { doubleCast: 2 },
  'src/server/effects-recent-route.test.ts': { doubleCast: 1 },
  'src/server/element-projection.transports.test.ts': { doubleCast: 1 },
  'src/server/express.body-limit.test.ts': { doubleCast: 2 },
  'src/server/handlers.action-request-passthrough.test.ts': { doubleCast: 2 },
  'src/server/handlers.capture-feed.test.ts': { doubleCast: 2 },
  'src/server/handlers.capture-unavailable.test.ts': { doubleCast: 1 },
  'src/server/handlers.control-batch.component-action-executor.test.ts': { doubleCast: 2 },
  'src/server/handlers.control-elements-row-role.test.ts': { doubleCast: 2 },
  'src/server/handlers.element-state-parity.arming.test.ts': { doubleCast: 1 },
  'src/server/handlers.execute-with-diff-timeline.test.ts': { doubleCast: 8 },
  'src/server/handlers.execute-with-diff-verdict.test.ts': { doubleCast: 2 },
  'src/server/handlers.geometry.test.ts': { doubleCast: 4 },
  'src/server/handlers.inner-failure-envelope.test.ts': { doubleCast: 3 },
  'src/server/handlers.phase1-2.test.ts': { doubleCast: 1, directive: 2 },
  'src/server/handlers.registry-label.redaction.test.ts': { doubleCast: 1 },
  'src/server/handlers.style-inference-audit.test.ts': { doubleCast: 4 },
  'src/server/handlers.style-inference-nodom.test.ts': { doubleCast: 1 },
  'src/server/handlers.thrown-codes.test.ts': { doubleCast: 3 },
  'src/server/handlers.wait-options.route.test.ts': { doubleCast: 2 },
  'src/server/nextjs.heartbeat-fleet-registered.test.ts': { doubleCast: 1 },
  'src/server/nextjs.malformed-body.test.ts': { doubleCast: 4 },
  'src/server/nextjs.window-label.test.ts': { doubleCast: 1 },
  'src/server/page-health.observation.test.ts': { doubleCast: 4 },
  'src/server/page-keyboard-and-batch-read.test.ts': { doubleCast: 1 },
  'src/server/per-user-tab-scoping.test.ts': { doubleCast: 2 },
  'src/server/recovery-attempt.verdict.test.ts': { doubleCast: 1 },
  'src/server/redaction-surface.guard-reach.test.ts': { doubleCast: 1 },
  'src/server/relay-bus.presence-unknown.test.ts': { doubleCast: 1 },
  'src/server/relay-bus.redaction.test.ts': { doubleCast: 1 },
  'src/server/relay-bus.redis.test.ts': { doubleCast: 4, directive: 1 },
  'src/server/relay-handlers.instrument-unavailable.test.ts': { doubleCast: 14 },
  'src/server/relay-handlers.live-reads.test.ts': { doubleCast: 2 },
  'src/server/relay-handlers.no-result-timeout.test.ts': { doubleCast: 5 },
  'src/server/relay-handlers.per-user-scoping.test.ts': { doubleCast: 4 },
  'src/server/relay-handlers.relay-destroyed.test.ts': { doubleCast: 1 },
  'src/server/relay-handlers.timeout-kind.test.ts': { doubleCast: 1 },
  'src/server/relay-instrument-unavailable.e2e.test.ts': { doubleCast: 2 },
  'src/server/relay-per-tab-routing.test.ts': { doubleCast: 8 },
  'src/server/relay-scoping.ratchet.test.ts': { doubleCast: 2 },
  'src/server/relay-shared-state.probes.test.ts': { doubleCast: 2 },
  'src/server/relay-sse-failure-verdict.test.ts': { doubleCast: 1 },
  'src/server/relay-tab-pin.ratchet.test.ts': { doubleCast: 1 },
  'src/server/relay-transport-liveness.test.ts': { doubleCast: 1 },
  'src/server/reserved-caller.query-sweep.test.ts': { doubleCast: 1 },
  'src/server/route-arguments.in-process.test.ts': { doubleCast: 1 },
  'src/server/route-body-default.test.ts': { doubleCast: 1 },
  'src/server/standalone.robustness.test.ts': { doubleCast: 3 },
  'src/server/visible-verdict.find-by-text-and-wait.test.ts': { doubleCast: 2 },
  'src/server/vision-assert.relay-route.test.ts': { doubleCast: 2 },
  'src/server/window-scope.test.ts': { doubleCast: 1 },
  'src/server/ws-stream-adapter.test.ts': { doubleCast: 1 },
  'src/specs/__tests__/design-compare.review-fixes-2.test.ts': { doubleCast: 5 },
  'src/specs/__tests__/design-compare.test.ts': { doubleCast: 2 },
  'src/specs/__tests__/design-snapshot.test.ts': { doubleCast: 1 },
  'src/specs/__tests__/quality-contexts.data-dense.test.ts': { doubleCast: 3 },
  'src/specs/__tests__/quality/consistency-metrics.test.ts': { doubleCast: 1 },
  'src/specs/__tests__/quality/contrast.test.ts': { doubleCast: 2 },
  'src/specs/__tests__/quality/disproportionate-space.test.ts': { doubleCast: 2 },
  'src/specs/__tests__/quality/information-density.test.ts': { doubleCast: 1 },
  'src/specs/__tests__/quality/overflow.test.ts': { doubleCast: 3 },
  'src/specs/__tests__/quality/primary-list.test.ts': { doubleCast: 2 },
  'src/specs/__tests__/quality/redundant-text.test.ts': { doubleCast: 1 },
  'src/specs/__tests__/style-inference.review-fixes.test.ts': { doubleCast: 2 },
  'src/specs/__tests__/style-inference.test.ts': { doubleCast: 1 },
  'src/specs/design-audit-core.test.ts': { doubleCast: 1 },
  'src/toast/__tests__/toast-capture.test.ts': { directive: 1 },
  'src/toast/toast-capture.smoke.test.ts': { any: 2 },
  'src/vision/dom-assertions.smoke.test.ts': { doubleCast: 4, any: 1 },
};

/** Total of `ESCAPE_BUDGET`. Only ever lowered. */
const UNMARKED_CEILING = 594;

/** Marked (kept) boundaries per category, package-wide. A new boundary is an edit here. */
const BOUNDARY_CEILING: Record<Category, number> = {
  doubleCast: 2,
  any: 0,
  directive: 0,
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

  const visit = (node: ts.Node) => {
    if (isAssertion(node)) {
      const inner = unwrap(node.expression);
      if (isAssertion(inner) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) {
        record('doubleCast', lineOf(node.getStart(source)), lineOf(node.getEnd()));
      }
    } else if (node.kind === ts.SyntaxKind.AnyKeyword) {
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

/** Every `*.test.ts(x)` / `*.test-d.ts` under `dir`, package-relative with `/`. */
function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...testFiles(full));
    } else if (/\.test\.tsx?$|\.test-d\.ts$/.test(entry.name)) {
      out.push(relative(PACKAGE_DIR, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

const sum = (counts: Counts) => CATEGORIES.reduce((n, c) => n + (counts[c] ?? 0), 0);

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
      'const a = 1 as unknown as any;',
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
});

describe('the test type-escape census', () => {
  const files = testFiles(join(PACKAGE_DIR, 'src')).sort();
  const census = new Map(
    files.map((file) => [
      file,
      censusOf(file, readFileSync(join(PACKAGE_DIR, file), 'utf8'), file.endsWith('.test-d.ts')),
    ])
  );

  // A floor just under the population at the time of writing (633), so a walk
  // regression that drops a directory of budget-free files is caught too.
  it('walks the whole population', () => {
    expect(files.length).toBeGreaterThan(600);
  });

  it('every file holds exactly its budgeted unmarked escapes', () => {
    const drift: string[] = [];
    const names = new Set([...census.keys(), ...Object.keys(ESCAPE_BUDGET)]);
    for (const file of [...names].sort()) {
      const actual = census.get(file)?.unmarked ?? {};
      const budget = ESCAPE_BUDGET[file] ?? {};
      for (const category of CATEGORIES) {
        const have = actual[category] ?? 0;
        const allowed = budget[category] ?? 0;
        if (have !== allowed) {
          drift.push(
            have > allowed
              ? `${file}: ${have} unmarked ${category} escape(s), budget ${allowed} — remove the new escape (or mark a genuine boundary with "type-boundary: <reason>")`
              : `${file}: ${have} unmarked ${category} escape(s), budget ${allowed} — lower ESCAPE_BUDGET to record the reduction (delete the entry at zero)`
          );
        }
      }
    }
    expect(drift).toEqual([]);
  });

  it('the budget holds no zero entries and its total is within UNMARKED_CEILING', () => {
    const zeros = Object.entries(ESCAPE_BUDGET)
      .filter(([, counts]) => sum(counts) === 0 || Object.values(counts).includes(0))
      .map(([file]) => file);
    expect(zeros).toEqual([]);
    const total = Object.values(ESCAPE_BUDGET).reduce((n, counts) => n + sum(counts), 0);
    expect(total).toBeLessThanOrEqual(UNMARKED_CEILING);
  });

  it('marked boundaries stay within BOUNDARY_CEILING per category', () => {
    const marked: Record<Category, number> = { doubleCast: 0, any: 0, directive: 0 };
    for (const c of census.values()) {
      for (const category of CATEGORIES) marked[category] += c.marked[category] ?? 0;
    }
    const over = CATEGORIES.filter((c) => marked[c] > BOUNDARY_CEILING[c]).map(
      (c) => `${c}: ${marked[c]} marked, ceiling ${BOUNDARY_CEILING[c]}`
    );
    expect(over).toEqual([]);
  });

  it('every budgeted file exists', () => {
    const missing = Object.keys(ESCAPE_BUDGET).filter(
      (file) => !existsSync(join(PACKAGE_DIR, file))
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

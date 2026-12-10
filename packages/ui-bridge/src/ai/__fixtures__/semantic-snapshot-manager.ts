/**
 * Test-only: a REAL {@link SemanticSnapshotManager} whose `createSnapshot` is
 * the caller's (plan `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Tests that drive a consumer (`ChangeTracker`, `BackgroundObserver`, …) want to
 * script the snapshots it sees. Building a `{ createSnapshot }` literal and
 * casting it `as unknown as SemanticSnapshotManager` pins nothing about the
 * manager's type; replacing the one method on a real instance keeps the full
 * declared type, so `createSnapshot` is checked against its real signature.
 */

import { createSnapshotManager, type SemanticSnapshotManager } from '../semantic-snapshot';

export function makeSemanticSnapshotManager(
  createSnapshot: SemanticSnapshotManager['createSnapshot']
): SemanticSnapshotManager {
  const manager = createSnapshotManager();
  manager.createSnapshot = createSnapshot;
  return manager;
}

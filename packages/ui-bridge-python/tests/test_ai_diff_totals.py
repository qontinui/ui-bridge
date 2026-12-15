"""``SemanticDiff`` reads the totals a door answers beside its capped lists.

A door caps ``changes.appeared``, ``changes.disappeared`` and
``changes.modified`` at ``maxModifications`` and says how many there were in
``appearedTotal`` / ``appearedTruncated``, ``disappearedTotal`` /
``disappearedTruncated`` and ``modifiedTotal`` / ``modifiedTruncated`` (plan
``2026-12-14-game-bridge-residue-followups``, Phase 5).
"""

from __future__ import annotations

from ui_bridge.ai_types import SemanticDiff


def _wire(**extra: object) -> dict[str, object]:
    return {
        "summary": "Appeared: a, ... and 2 more",
        "fromSnapshotId": "snapshot-1-1",
        "toSnapshotId": "snapshot-2-2",
        "changes": {
            "appeared": [{"elementId": "a", "description": "a", "type": "button"}],
            "disappeared": [],
            "modified": [],
        },
        "durationMs": 1.5,
        "timestamp": 2,
        **extra,
    }


def test_reads_the_six_totals_by_their_wire_names() -> None:
    diff = SemanticDiff.model_validate(
        _wire(
            modifiedTotal=0,
            modifiedTruncated=False,
            appearedTotal=3,
            appearedTruncated=True,
            disappearedTotal=0,
            disappearedTruncated=False,
        )
    )
    assert diff.appeared_total == 3
    assert diff.appeared_truncated is True
    assert diff.disappeared_total == 0
    assert diff.disappeared_truncated is False
    assert diff.modified_total == 0
    assert diff.modified_truncated is False
    assert len(diff.changes.appeared) == 1


def test_a_server_without_the_totals_reads_them_as_none() -> None:
    diff = SemanticDiff.model_validate(_wire())
    assert diff.appeared_total is None
    assert diff.appeared_truncated is None
    assert diff.modified_total is None


def test_dumps_them_under_their_wire_names() -> None:
    diff = SemanticDiff.model_validate(_wire(appearedTotal=3, appearedTruncated=True))
    dumped = diff.model_dump(by_alias=True)
    assert dumped["appearedTotal"] == 3
    assert dumped["appearedTruncated"] is True

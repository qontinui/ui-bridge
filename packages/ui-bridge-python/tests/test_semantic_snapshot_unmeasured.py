"""``SemanticSnapshot`` keeps the ids whose visibility was not measured."""

from __future__ import annotations

from typing import Any

from ui_bridge.ai_types import SemanticSnapshot

PAYLOAD: dict[str, Any] = {
    "timestamp": 1,
    "snapshotId": "s1",
    "page": {"url": "http://localhost/", "title": "Page", "activeModals": []},
    "elements": [],
    "forms": [],
    "activeModals": [],
    "summary": "",
    "elementCounts": {},
}


def test_unmeasured_ids_are_read_from_the_wire() -> None:
    snapshot = SemanticSnapshot.model_validate({**PAYLOAD, "visibilityUnmeasured": ["ship"]})
    assert snapshot.visibility_unmeasured == ["ship"]


def test_a_server_that_predates_the_list_reads_as_empty() -> None:
    assert SemanticSnapshot.model_validate(PAYLOAD).visibility_unmeasured == []

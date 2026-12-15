"""``ai.diff(tab_id=...)`` pins the relayed diff to one tab.

Over a relay each tab's page keeps its own ``/ai/diff`` history, so a ``since``
names one tab's snapshot (plan ``2026-12-14-game-bridge-residue-followups``,
Phase 2). The clients sent no tab pin at all. They now send ``tabId`` when
given one, and nothing for ``None`` or ``""``, which the relay reads as no pin.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from ui_bridge.async_client import AsyncUIBridgeClient
from ui_bridge.client import UIBridgeClient

BASE_URL = "http://127.0.0.1:9876"

# (kwargs to diff(), the params the request must carry)
CASES: list[tuple[dict[str, Any], dict[str, Any] | None]] = [
    ({"tab_id": "tab-b"}, {"tabId": "tab-b"}),
    ({"tab_id": "tab-b", "since": "snapshot-3-1"}, {"since": "snapshot-3-1", "tabId": "tab-b"}),
    ({"tab_id": "tab-b", "since": 0}, {"since": 0, "tabId": "tab-b"}),
    ({"tab_id": None}, None),
    ({"tab_id": ""}, None),
    ({"tab_id": "", "since": 5}, {"since": 5}),
]


def _response(body: dict[str, object]) -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = body
    return response


@pytest.mark.parametrize(("kwargs", "params"), CASES)
def test_sync_diff_sends_tab_id_only_when_given(
    kwargs: dict[str, Any], params: dict[str, Any] | None
) -> None:
    client = UIBridgeClient(base_url=BASE_URL)
    answer = _response({"success": True, "data": None})

    with patch.object(client._client, "request", return_value=answer) as request:
        assert client.ai.diff(**kwargs) is None

    assert request.call_args.args[1].endswith("/ai/diff")
    assert request.call_args.kwargs["params"] == params


@pytest.mark.asyncio
@pytest.mark.parametrize(("kwargs", "params"), CASES)
async def test_async_diff_sends_tab_id_only_when_given(
    kwargs: dict[str, Any], params: dict[str, Any] | None
) -> None:
    client = AsyncUIBridgeClient(base_url=BASE_URL)
    answer = _response({"success": True, "data": None})

    with patch.object(client._client, "request", AsyncMock(return_value=answer)) as request:
        assert await client.ai.diff(**kwargs) is None

    assert request.call_args.args[1].endswith("/ai/diff")
    assert request.call_args.kwargs["params"] == params

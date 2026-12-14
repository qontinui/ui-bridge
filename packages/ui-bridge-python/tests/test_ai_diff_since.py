"""``ai.diff(since=...)`` sends ``since`` as the caller gave it.

``GET /ai/diff?since=`` takes a timestamp in milliseconds or a ``snapshotId``
(plan ``2026-12-13-game-bridge-followups-residue``, Phase 1). The clients
typed ``since`` as ``int`` and sent it only when truthy, so they could send no
id and dropped ``0``.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from ui_bridge.async_client import AsyncUIBridgeClient
from ui_bridge.client import UIBridgeClient, UIBridgeError

BASE_URL = "http://127.0.0.1:9876"

SINCE_VALUES: list[int | str] = [0, 1797000000000, "snapshot-3-1797000000000"]


def _response(body: dict[str, object]) -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = body
    return response


class TestSyncDiffSince:
    @pytest.mark.parametrize("since", SINCE_VALUES)
    def test_sends_since_as_given(self, since: int | str) -> None:
        client = UIBridgeClient(base_url=BASE_URL)
        answer = _response({"success": True, "data": None})

        with patch.object(client._client, "request", return_value=answer) as request:
            assert client.ai.diff(since=since) is None

        assert request.call_args.args[0] == "GET"
        assert request.call_args.args[1].endswith("/ai/diff")
        assert request.call_args.kwargs["params"] == {"since": since}

    def test_without_since_sends_no_params(self) -> None:
        client = UIBridgeClient(base_url=BASE_URL)
        answer = _response({"success": True, "data": None})

        with patch.object(client._client, "request", return_value=answer) as request:
            client.ai.diff()

        assert request.call_args.kwargs["params"] is None

    def test_a_refused_since_raises_with_the_validation_code(self) -> None:
        client = UIBridgeClient(base_url=BASE_URL)
        answer = _response(
            {
                "success": False,
                "error": 'No retained snapshot for since="snapshot-999-1": ...',
                "code": "UB-VALIDATION-ERROR",
            }
        )

        with patch.object(client._client, "request", return_value=answer):
            with pytest.raises(UIBridgeError) as raised:
                client.ai.diff(since="snapshot-999-1")

        assert raised.value.code == "UB-VALIDATION-ERROR"


class TestAsyncDiffSince:
    # The httpx client is patched, as in the sync tests, so the client's own
    # ``_request`` runs: dropping or rewriting a falsy ``since`` there is caught.
    @pytest.mark.asyncio
    @pytest.mark.parametrize("since", SINCE_VALUES)
    async def test_sends_since_as_given(self, since: int | str) -> None:
        client = AsyncUIBridgeClient(base_url=BASE_URL)
        answer = _response({"success": True, "data": None})

        with patch.object(client._client, "request", AsyncMock(return_value=answer)) as request:
            assert await client.ai.diff(since=since) is None

        assert request.call_args.args[0] == "GET"
        assert request.call_args.args[1].endswith("/ai/diff")
        assert request.call_args.kwargs["params"] == {"since": since}

    @pytest.mark.asyncio
    async def test_without_since_sends_no_params(self) -> None:
        client = AsyncUIBridgeClient(base_url=BASE_URL)
        answer = _response({"success": True, "data": None})

        with patch.object(client._client, "request", AsyncMock(return_value=answer)) as request:
            await client.ai.diff()

        assert request.call_args.kwargs["params"] is None

    @pytest.mark.asyncio
    async def test_a_refused_since_raises_with_the_validation_code(self) -> None:
        client = AsyncUIBridgeClient(base_url=BASE_URL)
        answer = _response(
            {
                "success": False,
                "error": 'No retained snapshot for since="snapshot-999-1": ...',
                "code": "UB-VALIDATION-ERROR",
            }
        )

        with patch.object(client._client, "request", AsyncMock(return_value=answer)):
            with pytest.raises(UIBridgeError) as raised:
                await client.ai.diff(since="snapshot-999-1")

        assert raised.value.code == "UB-VALIDATION-ERROR"

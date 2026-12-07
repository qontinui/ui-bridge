"""
``html5`` on ``drag``: the exact wire ``params``, sync and async. Unset sends no
``html5``, so the executor's own default applies, and the React relay's is on.
``True`` and ``False`` are sent as given, so ``False`` turns the HTML5 drag
events off over the relay too.
"""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from ui_bridge import AsyncUIBridgeClient, UIBridgeClient

ACTION_DATA = {"success": True, "data": {"success": True, "durationMs": 5.0, "timestamp": 1}}


def _sync_params(**kwargs: Any) -> dict[str, Any]:
    client = UIBridgeClient(base_url="http://localhost:9876")
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = ACTION_DATA
    with patch.object(client._client, "request", return_value=response) as request:
        client.drag("src-1", target_position=(1, 2), **kwargs)
    body = request.call_args.kwargs["json"]
    assert body["action"] == "drag"
    params: dict[str, Any] = body["params"]
    return params


async def _async_params(**kwargs: Any) -> dict[str, Any]:
    client = AsyncUIBridgeClient(base_url="http://localhost:9876")
    client._request = AsyncMock(return_value=ACTION_DATA["data"])  # type: ignore[method-assign]
    await client.drag("src-1", target_position=(1, 2), **kwargs)
    body = client._request.call_args.kwargs["json"]
    assert body["action"] == "drag"
    params: dict[str, Any] = body["params"]
    return params


def test_sync_unset_sends_no_html5() -> None:
    assert "html5" not in _sync_params()


@pytest.mark.parametrize("value", [False, True])
def test_sync_html5_is_sent_as_given(value: bool) -> None:
    assert _sync_params(html5=value)["html5"] is value


@pytest.mark.asyncio
async def test_async_unset_sends_no_html5() -> None:
    assert "html5" not in await _async_params()


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [False, True])
async def test_async_html5_is_sent_as_given(value: bool) -> None:
    assert (await _async_params(html5=value))["html5"] is value

"""``get_metrics`` over a page that runs no metrics collector.

Plan ``2026-12-25-ui-bridge-metrics-and-action-history-follow-ups`` Phase 2:
the server refuses the read, in process and over the relay, and both clients
raise that refusal by its code. Fed through real HTTP plumbing.
"""

from __future__ import annotations

import httpx
import pytest

from ui_bridge.async_client import AsyncUIBridgeClient
from ui_bridge.client import UIBridgeClient, UIBridgeError

MESSAGE = (
    "METRICS_UNAVAILABLE: No metrics collector is running in this page, "
    "so its interaction metrics are UNKNOWN (not zero)"
)


def _refuse(request: httpx.Request) -> httpx.Response:
    assert request.url.path.endswith("/debug/metrics")
    return httpx.Response(
        200,
        json={
            "success": False,
            "error": MESSAGE,
            "code": "UB-OBS-PRODUCER-NOT-RUN",
            "data": {"failureDetails": {"errorCode": "METRICS_UNAVAILABLE", "message": MESSAGE}},
            "timestamp": 1,
        },
    )


def test_get_metrics_raises_the_refusal() -> None:
    client = UIBridgeClient()
    client._client = httpx.Client(transport=httpx.MockTransport(_refuse))
    with pytest.raises(UIBridgeError) as raised:
        client.get_metrics()
    assert raised.value.code == "UB-OBS-PRODUCER-NOT-RUN"


@pytest.mark.asyncio
async def test_async_get_metrics_raises_the_refusal() -> None:
    client = AsyncUIBridgeClient()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(_refuse))
    with pytest.raises(UIBridgeError) as raised:
        await client.get_metrics()
    assert raised.value.code == "UB-OBS-PRODUCER-NOT-RUN"

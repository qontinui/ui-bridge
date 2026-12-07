"""Test configuration.

Stub out missing modules that are imported by ui_bridge.__init__
but may not exist yet during development.
"""

import importlib
import json
import sys
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest


def _ensure_module(name: str) -> None:
    """Try to import the real module; register a stub only if it truly does not exist."""
    if name not in sys.modules:
        try:
            importlib.import_module(name)
        except (ImportError, ModuleNotFoundError):
            sys.modules[name] = MagicMock()


# Stub out modules that __init__.py imports but may not exist yet.
# This lets tests import from ui_bridge.types and ui_bridge.client
# without needing every submodule to be fully implemented.
_ensure_module("ui_bridge.states")
_ensure_module("ui_bridge.ai_types")
_ensure_module("ui_bridge.recovery_types")


def _log_entries(log_file: Path, event_type: str) -> list[dict[str, Any]]:
    """The entries of *event_type* the client's logger wrote to *log_file*."""
    entries = [json.loads(line) for line in log_file.read_text(encoding="utf-8").splitlines()]
    return [entry for entry in entries if entry["event_type"] == event_type]


@pytest.fixture
def log_entries() -> Any:
    """Read a client log file's entries of one event type (``request_fail``, ``action_fail``)."""
    return _log_entries

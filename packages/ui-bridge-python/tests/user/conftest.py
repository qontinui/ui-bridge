from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from .imitation import Imitation


@pytest.fixture
def imitation(tmp_path: Path) -> Iterator[Imitation]:
    screen = Imitation(tmp_path / "screen.sock")
    yield screen
    screen.close()

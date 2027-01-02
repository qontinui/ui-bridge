"""Is this the same screen? Small grey copies of the picture, without the mouse pointer."""

from __future__ import annotations

import base64
from typing import Any

import numpy as np
from PIL import Image

from .screen import Picture

_WIDTH, _HEIGHT = 64, 40


def small(picture: Picture) -> Any:
    """A grey copy of 64 x 40 points."""
    grey = Image.fromarray(picture).convert("L")
    return np.asarray(grey.resize((_WIDTH, _HEIGHT), Image.Resampling.BILINEAR), dtype=np.uint8)


def unlike(one: Any, other: Any) -> float:
    """The part of two small copies that differs, from 0 to 1."""
    return float((np.abs(one.astype(np.int16) - other.astype(np.int16)) > 12).mean())


def to_text(copy: Any) -> str:
    return base64.b64encode(copy.tobytes()).decode()


def from_text(text: str) -> Any:
    return np.frombuffer(base64.b64decode(text), np.uint8).reshape(_HEIGHT, _WIDTH)

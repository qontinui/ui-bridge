"""Is this the same screen? Grey copies of the picture, without the mouse pointer."""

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


def around(picture: Picture, x: int, y: int) -> Any:
    """A grey copy, at full size, of the 96 x 64 points around a place."""
    part = picture[max(0, y - 32) : y + 32, max(0, x - 48) : x + 48]
    return np.asarray(Image.fromarray(part).convert("L"), dtype=np.uint8)


def unlike(one: Any, other: Any) -> float:
    """The part of two copies that differs, from 0 to 1."""
    if one.shape != other.shape:
        return 1.0
    return float((np.abs(one.astype(np.int16) - other.astype(np.int16)) > 12).mean())


def to_json(copy: Any) -> dict[str, Any]:
    return {"shape": copy.shape, "data": base64.b64encode(copy.tobytes()).decode()}


def from_json(saved: dict[str, Any]) -> Any:
    return np.frombuffer(base64.b64decode(saved["data"]), np.uint8).reshape(saved["shape"])

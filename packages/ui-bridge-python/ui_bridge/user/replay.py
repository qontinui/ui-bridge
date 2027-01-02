"""
Repeat the recorded inputs of a run, without a model.

Before each input it waits until the screen is quiet and looks like the one the
model saw when it chose that input: roughly everywhere, and closely around the place
it aims at. It stops at the first screen that never does.
"""

from __future__ import annotations

import os
import time
from collections.abc import Callable
from typing import Any

from PIL import Image

from .compare import around, from_json, small, unlike
from .record import Run, RunFolderError, read_log
from .screen import RemoteScreen
from .tools import INPUTS, perform, target

_MOST_UNLIKE = 0.06
_MOST_UNLIKE_AT_TARGET = 0.1


def _differs(screen: RemoteScreen, line: dict[str, Any], expected: Any) -> str | None:
    """How the screen now is not the one of the recorded input, or None when it is."""
    picture = screen.picture()
    part = unlike(small(picture), expected)
    if part > _MOST_UNLIKE:
        return f"{part:.0%} of the screen is not as recorded"
    aim = target(line["args"])
    if aim is not None:
        part = unlike(around(picture, *aim), from_json(line["aimed_at"]))
        if part > _MOST_UNLIKE_AT_TARGET:
            return f"{part:.0%} of the place it aims at is not as recorded"
    return None


def _save(screen: RemoteScreen, run: Run, name: str) -> None:
    with run.create(name) as file:
        Image.fromarray(screen.picture(pointer=True)).save(file, "PNG")


def replay(
    screen: RemoteScreen,
    recorded: str | os.PathLike[str],
    run: Run,
    *,
    first: int = 1,
    last: int | None = None,
    patience: float = 90.0,
    say: Callable[[str], None] = print,
) -> bool:
    """
    Repeat the calls ``first`` to ``last``. False when the screen never looked as recorded.

    It waits ``patience`` seconds for a screen, and as much longer as the recorded run
    took there. What it says names no typed text.
    """
    expected: Any = None
    shown_at = 0.0
    began = time.monotonic()
    for line in read_log(recorded):
        if line["event"] == "seen":
            expected = from_json(line["small"])
        if line["event"] != "call" or line["tool"] == "report" or line["tool"] not in INPUTS:
            continue
        n, tool, args = line["n"], line["tool"], line["args"]
        if expected is None:
            raise RunFolderError(f"{recorded} holds no pictures. Repeat a run that serve wrote.")
        gap, shown_at = line["t"] - shown_at, line["t"]
        if n < first or (last is not None and n > last):
            continue
        screen.wait_until_quiet(time.monotonic(), quiet=0.5, most=20)
        end = time.monotonic() + patience + gap
        while (differs := _differs(screen, line, expected)) is not None:
            if time.monotonic() > end:
                _save(screen, run, f"stopped-{n:04d}.png")
                run.write(event="end", t=round(time.monotonic() - began, 3), reason="unlike")
                say(f"Stopped before call {n}: {differs}.")
                return False
            time.sleep(0.2)
        run.write(event="call", n=n, t=round(time.monotonic() - began, 3), tool=tool, args=args)
        perform(screen, tool, args)
        say(f"{time.monotonic() - began:6.1f} s  call {n}  {tool}")
    screen.wait_until_quiet(time.monotonic(), quiet=0.5, most=20)
    _save(screen, run, "end.png")
    run.write(event="end", t=round(time.monotonic() - began, 3), reason="done")
    return True

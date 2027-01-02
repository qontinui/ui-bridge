"""
Repeat the recorded inputs of a run, without a model.

Before each input it waits until the screen is quiet and looks like the one the
model saw when it chose that input. It stops at the first screen that never does.
"""

from __future__ import annotations

import os
import time
from collections.abc import Callable
from typing import Any

from PIL import Image

from .compare import from_text, small, unlike
from .record import Run, read_log
from .screen import RemoteScreen
from .tools import INPUTS, perform

_MOST_UNLIKE = 0.06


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
            expected = from_text(line["small"])
        if line["event"] != "call" or line["tool"] == "report" or line["tool"] not in INPUTS:
            continue
        n, tool, args = line["n"], line["tool"], line["args"]
        gap, shown_at = line["t"] - shown_at, line["t"]
        if n < first or (last is not None and n > last):
            continue
        screen.wait_until_quiet(time.monotonic(), quiet=0.5, most=20)
        end = time.monotonic() + patience + gap
        while (differs := unlike(small(screen.picture()), expected)) > _MOST_UNLIKE:
            if time.monotonic() > end:
                _save(screen, run, f"stopped-{n:04d}.png")
                run.write(event="end", t=round(time.monotonic() - began, 3), reason="unlike")
                say(f"Stopped before call {n}: {differs:.0%} of the screen is not as recorded.")
                return False
            time.sleep(0.2)
        run.write(event="call", n=n, t=round(time.monotonic() - began, 3), tool=tool, args=args)
        perform(screen, tool, args)
        say(f"{time.monotonic() - began:6.1f} s  call {n}  {tool}")
    screen.wait_until_quiet(time.monotonic(), quiet=0.5, most=20)
    _save(screen, run, "end.png")
    run.write(event="end", t=round(time.monotonic() - began, 3), reason="done")
    return True

"""
The private folder of a run, and the one way out of it.

A run writes everything down: the pictures, the typed text, the model's own words.
That makes it possible to repeat the run, and it is why the folder is readable only
by its owner. :func:`published` makes the record that may leave it. It copies named
fields only, so something new in the log stays private until it is added there.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
from pathlib import Path
from typing import IO, Any

LOG = "log.jsonl"
FRAMES = "frames"
_HASH_KEY = "hash.key"

#: What each tool's arguments may show. Typed text and keys are added as a length, long texts with a hash.
_SHOWN_ARGS: dict[str, tuple[str, ...]] = {
    "look": (),
    "click": ("x", "y", "button", "double", "hold"),
    "move": ("x", "y"),
    "drag": ("x0", "y0", "x1", "y1", "hold"),
    "scroll": ("x", "y", "notches", "hold"),
    "type": (),
    "key": (),
    "wait": ("seconds", "until_screen_changes"),
    "report": ("outcome",),
}
_SHORTEST_HASHED = 8
_HIDDEN_ARGS = {"type": "text", "key": "keys"}
_SHOWN_FIELDS: dict[str, tuple[str, ...]] = {
    "start": ("event", "t", "width", "height"),
    "call": ("event", "n", "t", "thinking_s", "tool"),
    "seen": ("event", "n", "t", "changed", "screen", "seen_before"),
    # Not the single changes: each typed letter paints one, and its size tells which letter.
    "changes": ("event", "n", "t", "first_pixel_ms", "first_effect_ms", "last_change_ms"),
    "refused": ("event", "t", "reason"),
    "failed": ("event", "n", "t", "reason"),
    "end": ("event", "t", "reason"),
}


class RunFolderError(RuntimeError):
    """The folder cannot be used for a run."""


def _inside_git_checkout(folder: Path) -> Path | None:
    return next((f for f in (folder, *folder.parents) if (f / ".git").exists()), None)


class Run:
    """The folder of one run: a log with one JSON object per line, and the pictures."""

    def __init__(self, folder: str | os.PathLike[str]) -> None:
        self.folder = Path(folder).resolve()
        checkout = _inside_git_checkout(self.folder)
        if checkout is not None:
            raise RunFolderError(
                f"{self.folder} is inside the git checkout {checkout}. A run holds typed text and "
                "pictures, which must not be committed. Choose a folder outside."
            )
        try:
            self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            found = self.folder.stat()
        except OSError as error:
            raise RunFolderError(f"{self.folder} cannot be made: {error}") from error
        if found.st_uid != os.getuid() or found.st_mode & 0o077:
            raise RunFolderError(
                f"Others can open {self.folder}. Make it yours alone: chmod 700, or name a new folder."
            )
        if (self.folder / LOG).exists():
            raise RunFolderError(f"{self.folder} already holds a run. Name a new folder.")
        (self.folder / FRAMES).mkdir(mode=0o700, exist_ok=True)
        with self.create(_HASH_KEY) as file:
            file.write(secrets.token_bytes(32))
        self._log = self.create(LOG)

    def create(self, name: str) -> IO[bytes]:
        """A new file in the folder, readable only by its owner."""
        path = self.folder / name
        return os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb")

    def write(self, **line: Any) -> None:
        """Add one line to the log. It is on its way to the disk before this returns."""
        self._log.write(json.dumps(line).encode() + b"\n")
        self._log.flush()

    def close(self) -> None:
        self._log.close()


def read_log(folder: str | os.PathLike[str]) -> list[dict[str, Any]]:
    """The lines of a run's log. A last line that was cut off by a stop is left out."""
    try:
        lines = (Path(folder) / LOG).read_bytes().split(b"\n")
    except OSError as error:
        raise RunFolderError(f"There is no recorded run in {folder}: {error}") from error
    return [json.loads(line) for line in lines[:-1]]


def published(folder: str | os.PathLike[str]) -> list[dict[str, Any]]:
    """
    The record of a run that may leave its folder.

    Tool, place, times, how much of the screen changed, and refusals. Of typed text and keys
    only the length. A typed text of 8 signs or more also has a hash, made with a random key
    that stays in the folder: two equal texts of a run can be recognised, and nobody can find
    a text by trying. Shorter ones have none, and after typing it is not said how much of the
    screen changed: text entered sign by sign could be worked out from both. Never in it: free
    text, pictures, where on the screen something changed, or anything a refused call said.
    """
    key = (Path(folder) / _HASH_KEY).read_bytes()
    record = []
    tool_of: dict[int, str] = {}
    for line in read_log(folder):
        shown = {name: line[name] for name in _SHOWN_FIELDS[line["event"]] if name in line}
        tool = line.get("tool")
        if line["event"] == "call":
            tool_of[line["n"]] = line["tool"]
        elif tool_of.get(line.get("n", 0)) in _HIDDEN_ARGS:
            shown.pop("changed", None)
        if tool in _SHOWN_ARGS:
            shown["tool"] = tool
            if line["event"] == "call":
                args = line["args"]
                shown["args"] = {name: args[name] for name in _SHOWN_ARGS[tool] if name in args}
                if tool in _HIDDEN_ARGS:
                    hidden: str = args[_HIDDEN_ARGS[tool]]
                    shown["args"]["length"] = len(hidden)
                    if tool == "type" and len(hidden) >= _SHORTEST_HASHED:
                        digest = hmac.new(key, hidden.encode(), hashlib.sha256)
                        shown["args"]["hash"] = digest.hexdigest()
        record.append(shown)
    return record

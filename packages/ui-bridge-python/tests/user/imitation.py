"""
A small imitation of a remote screen: an RFB 3.8 server with no screen behind it.

It is written from the protocol and uses nothing of the client, and it notes every
pointer and key event exactly as it arrived.
"""

from __future__ import annotations

import contextlib
import os
import socket
import struct
import threading
import time
from collections.abc import Callable
from pathlib import Path


class Imitation:
    def __init__(self, path: Path, width: int = 320, height: int = 200) -> None:
        self.path = path
        self.width, self.height = width, height
        self.events: list[tuple[str, int, int, int]] = []
        """("key", code, down, 0) or ("pointer", buttons, x, y), in the order they arrived."""
        self.on_event: Callable[[tuple[str, int, int, int]], None] = lambda event: None
        self.connected = False
        self.first_updates: list[bytes] = []
        """Sent before the first whole picture."""
        self.pointer_at: tuple[int, int] | None = None
        self.pointer_shape: bytes | None = None
        self.version = b"RFB 003.008\n"
        self.security = b"\x01\x01"
        self._listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        folder = os.open(path.parent, os.O_RDONLY)  # a socket address holds only 107 bytes
        self._listener.bind(f"/proc/self/fd/{folder}/{path.name}")
        os.close(folder)
        self._listener.listen(1)
        self._connection: socket.socket | None = None
        self._sending = threading.Lock()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    # -- what a test reads

    @property
    def keys(self) -> list[tuple[int, bool]]:
        return [(code, bool(down)) for kind, code, down, _ in self.events if kind == "key"]

    @property
    def keys_down(self) -> list[int]:
        return [code for code, down in self.keys if down]

    @property
    def presses(self) -> list[tuple[int, int, int]]:
        """(buttons, x, y) each time a button went down."""
        result, before = [], 0
        for kind, buttons, x, y in self.events:
            if kind == "pointer":
                if buttons and not before:
                    result.append((buttons, x, y))
                before = buttons
        return result

    def wait(self, until: Callable[[], bool], seconds: float = 10) -> None:
        end = time.monotonic() + seconds
        while not until():
            assert time.monotonic() < end, f"did not happen; events: {self.events[-10:]}"
            time.sleep(0.01)

    # -- what a test does

    def paint(self, x: int, y: int, width: int, height: int, colour: tuple[int, int, int]) -> None:
        red, green, blue = colour
        pixels = bytes((blue, green, red, 0)) * (width * height)
        self._update([struct.pack(">HHHHi", x, y, width, height, 0) + pixels])

    def copy(self, from_x: int, from_y: int, x: int, y: int, width: int, height: int) -> None:
        self._update([struct.pack(">HHHHiHH", x, y, width, height, 1, from_x, from_y)])

    def resize(self, width: int, height: int) -> None:
        self.width, self.height = width, height
        self._update([struct.pack(">HHHHi", 0, 0, width, height, -223)])

    def send(self, data: bytes) -> None:
        with self._sending:
            assert self._connection is not None
            self._connection.sendall(data)

    def hang_up(self) -> None:
        if self._connection is not None:
            with contextlib.suppress(OSError):
                self._connection.shutdown(socket.SHUT_RDWR)

    def close(self) -> None:
        self.hang_up()
        with contextlib.suppress(OSError):
            self._listener.shutdown(socket.SHUT_RDWR)
        self._listener.close()
        self._thread.join(5)

    # -- the protocol

    def _update(self, parts: list[bytes]) -> None:
        self.send(struct.pack(">BxH", 0, len(parts)) + b"".join(parts))

    def _run(self) -> None:
        with contextlib.suppress(OSError, EOFError):
            while True:
                self._connection, _ = self._listener.accept()
                self.connected = True
                with contextlib.suppress(OSError, EOFError), self._connection:
                    self._talk()
                self.connected = False

    def _read(self, count: int) -> bytes:
        assert self._connection is not None
        data = b""
        while len(data) < count:
            part = self._connection.recv(count - len(data))
            if not part:
                raise EOFError
            data += part
        return data

    def _talk(self) -> None:
        self.send(self.version)
        assert self._read(12) == b"RFB 003.008\n"
        self.send(self.security)
        assert self._read(1) == b"\x01"
        self.send(struct.pack(">I", 0))
        self._read(1)
        name = b"imitation"
        self.send(
            struct.pack(">HH16xI", self.width, self.height, len(name)) + name
        )
        while True:
            kind = self._read(1)[0]
            if kind == 0:
                # 32 bits per pixel, blue first: what paint() sends
                assert self._read(19)[3:16] == struct.pack(
                    ">BBBBHHHBBB", 32, 24, 0, 1, 255, 255, 255, 16, 8, 0
                )
            elif kind == 2:
                (count,) = struct.unpack(">xH", self._read(3))
                self._read(4 * count)
            elif kind == 3:
                incremental = self._read(9)[0]
                if not incremental:
                    for update in self.first_updates:
                        self.send(update)
                    self._whole_picture()
            elif kind == 4:
                down, code = struct.unpack(">BxxI", self._read(7))
                self._note(("key", code, down, 0))
            elif kind == 5:
                buttons, x, y = struct.unpack(">BHH", self._read(5))
                self._note(("pointer", buttons, x, y))
            else:
                raise AssertionError(f"unexpected message {kind}")

    def _note(self, event: tuple[str, int, int, int]) -> None:
        self.events.append(event)
        self.on_event(event)

    def _whole_picture(self) -> None:
        pixels = bytes((90, 90, 90, 0)) * (self.width * self.height)
        parts = [struct.pack(">HHHHi", 0, 0, self.width, self.height, 0) + pixels]
        if self.pointer_shape is not None:
            parts.append(self.pointer_shape)
        if self.pointer_at is not None:
            parts.append(struct.pack(">HHHHi", *self.pointer_at, 0, 0, -232))
        self._update(parts)

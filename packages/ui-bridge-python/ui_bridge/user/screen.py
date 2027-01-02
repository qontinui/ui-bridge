"""
The remote-screen client: a mouse, a keyboard and a picture.

It speaks RFB 3.8 over a socket file. A thread keeps the picture current and notes
the time of every real change, so a script can ask what an input did and how long
it took.
"""

from __future__ import annotations

import contextlib
import os
import socket
import stat
import struct
import threading
import time
from collections import deque
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any, NamedTuple, TypeAlias

import numpy as np

from .keys import chord, held_keys, strokes

Picture: TypeAlias = Any
"""A numpy array of bytes, height x width x 3, in the order red, green, blue."""

BUTTONS = {"left": 1, "middle": 2, "right": 3}

_RAW, _COPY, _POINTER_PLACE, _POINTER_SHAPE, _SCREEN_SIZE = 0, 1, -232, -239, -223
_WHEEL_UP, _WHEEL_DOWN = 8, 16
MOST_CHANGES = 100_000


class ScreenLostError(RuntimeError):
    """The connection to the screen broke. The last picture is old and is not given out."""


class Box(NamedTuple):
    """A rectangle that changed. ``x1`` and ``y1`` are outside it; ``pixels`` really differ."""

    x0: int
    y0: int
    x1: int
    y1: int
    pixels: int

    @property
    def area(self) -> int:
        return (self.x1 - self.x0) * (self.y1 - self.y0)

    def meets(self, other: Box) -> bool:
        return (
            self.x0 < other.x1
            and other.x0 < self.x1
            and self.y0 < other.y1
            and other.y0 < self.y1
        )

    def inside(self, area: tuple[int, int, int, int]) -> bool:
        return (
            self.x0 >= area[0]
            and self.y0 >= area[1]
            and self.x1 <= area[2]
            and self.y1 <= area[3]
        )


class Change(NamedTuple):
    """One changed rectangle and the ``time.monotonic()`` at which it arrived."""

    at: float
    box: Box


class _PointerShape(NamedTuple):
    pixels: Picture
    mask: Picture
    hot_x: int
    hot_y: int


class RemoteScreen:
    """
    One connection to a screen.

        with RemoteScreen("/run/box/screen.sock") as screen:
            pressed = screen.click(640, 400)
            screen.wait_until_quiet(pressed)
            print(screen.changes_since(pressed))

    Every input raises :class:`ScreenLostError` when the connection is gone and
    ``ValueError`` for a place outside the screen or an unknown key, before anything
    is sent. Buttons and keys are let go also when an input fails halfway.
    """

    def __init__(self, socket_file: str | os.PathLike[str], *, timeout: float = 60.0) -> None:
        self.width = 0
        self.height = 0
        self.name = ""
        self._error: str | None = None
        self._fb: Picture = np.zeros((0, 0, 4), np.uint8)
        self._missing: Picture = np.ones((0, 0), bool)  # no pixel has arrived here yet
        self._shape: _PointerShape | None = None
        self._pointer: tuple[int, int] | None = None
        self._moved = False
        self._changes: deque[Change] = deque(maxlen=MOST_CHANGES)
        self._changed = threading.Condition()
        self._sending = threading.Lock()
        self._first = threading.Event()
        self._socket = _connect(Path(socket_file), timeout)
        try:
            self._handshake()
        except (OSError, EOFError, struct.error) as error:
            self._socket.close()
            raise ScreenLostError(f"The screen did not answer as expected: {error}") from error
        except ScreenLostError:
            self._socket.close()
            raise
        # Reading may wait for ever: a screen can be quiet. Sending may not.
        self._socket.settimeout(None)
        self._socket.setsockopt(
            socket.SOL_SOCKET, socket.SO_SNDTIMEO, struct.pack("ll", 10, 0)
        )
        self._ask(incremental=False)
        self._reader = threading.Thread(target=self._read_loop, name="remote-screen", daemon=True)
        self._reader.start()
        if not self._first.wait(timeout):
            self.close()
            raise ScreenLostError(f"The screen sent no whole picture within {timeout:g} seconds.")
        try:
            self.check()
        except ScreenLostError:
            self.close()
            raise

    # -- connection -----------------------------------------------------------------

    def __enter__(self) -> RemoteScreen:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def close(self) -> None:
        """End the connection. Every later call raises :class:`ScreenLostError`."""
        with contextlib.suppress(OSError):
            self._socket.shutdown(socket.SHUT_RDWR)
        self._socket.close()
        self._lose("The connection was closed.")

    def check(self) -> None:
        """Raise :class:`ScreenLostError` when the connection is gone."""
        if self._error is not None:
            raise ScreenLostError(f"The connection to the screen broke: {self._error}")

    def _lose(self, why: str) -> None:
        with self._changed:
            if self._error is None:
                self._error = why
            self._changed.notify_all()
        self._first.set()

    def _read(self, count: int) -> bytearray:
        data = bytearray(count)
        view = memoryview(data)
        have = 0
        while have < count:
            got = self._socket.recv_into(view[have:])
            if not got:
                raise EOFError("it ended")
            have += got
        return data

    def _unpack(self, form: str) -> tuple[Any, ...]:
        return struct.unpack(form, self._read(struct.calcsize(form)))

    def _send(self, data: bytes) -> None:
        self.check()
        try:
            with self._sending:
                self._socket.sendall(data)
        except OSError as error:
            # A part may have been sent, so the stream cannot be used any more.
            self._lose(str(error))
            raise ScreenLostError(f"The connection to the screen broke: {error}") from error

    def _handshake(self) -> None:
        version = bytes(self._read(12))
        if version != b"RFB 003.008\n":
            raise ScreenLostError(f"This is not a screen that speaks RFB 3.8: {version!r}")
        self._socket.sendall(version)
        (count,) = self._unpack(">B")
        if count == 0:
            raise ScreenLostError(f"The screen refused the connection: {self._read_text()}")
        if 1 not in self._read(count):
            raise ScreenLostError(
                "The screen wants a password. Only one without is supported: who may open "
                "the socket file decides who may use it."
            )
        self._socket.sendall(b"\x01")
        (result,) = self._unpack(">I")
        if result != 0:
            raise ScreenLostError(f"The screen refused the connection: {self._read_text()}")
        self._socket.sendall(b"\x01")  # others may watch the same screen
        self.width, self.height = self._unpack(">HH16x")
        self.name = self._read_text()
        self._fb = np.zeros((self.height, self.width, 4), np.uint8)
        self._missing = np.ones((self.height, self.width), bool)
        # 32 bits per pixel, sent as blue, green, red, nothing
        self._socket.sendall(
            struct.pack(">BxxxBBBBHHHBBBxxx", 0, 32, 24, 0, 1, 255, 255, 255, 16, 8, 0)
        )
        wanted = (_RAW, _COPY, _POINTER_SHAPE, _POINTER_PLACE, _SCREEN_SIZE)
        self._socket.sendall(struct.pack(f">BxH{len(wanted)}i", 2, len(wanted), *wanted))

    def _read_text(self) -> str:
        (length,) = self._unpack(">I")
        if length > 1 << 20:
            raise ScreenLostError("The screen sent a text that is too long.")
        return self._read(length).decode("utf-8", "replace")

    def _ask(self, *, incremental: bool) -> None:
        self._send(struct.pack(">BBHHHH", 3, int(incremental), 0, 0, self.width, self.height))

    # -- reading the picture --------------------------------------------------------

    def _read_loop(self) -> None:
        try:
            while True:
                (kind,) = self._unpack(">B")
                if kind == 0:
                    self._read_update()
                elif kind == 1:  # colour map: not used with 32 bits per pixel
                    (colours,) = self._unpack(">xxxH")
                    self._read(6 * colours)
                elif kind == 2:  # bell
                    pass
                elif kind == 3:  # clipboard of the screen
                    (length,) = self._unpack(">xxxI")
                    while length:
                        length -= len(self._read(min(length, 1 << 16)))
                else:
                    raise ValueError(f"unknown message {kind}")
        except ScreenLostError:
            pass
        except Exception as error:  # whatever ends this thread must not look like a quiet screen
            self._lose(str(error) or type(error).__name__)

    def _read_update(self) -> None:
        (count,) = self._unpack(">xH")
        boxes: list[Box] = []
        resized = False
        for _ in range(count):
            x, y, width, height, encoding = self._unpack(">HHHHi")
            if encoding == _SCREEN_SIZE:
                boxes.append(self._resize(width, height))
                resized = True
            elif encoding == _POINTER_SHAPE:
                self._read_pointer(x, y, width, height)
            elif encoding == _POINTER_PLACE:
                if not self._moved:  # afterwards this program moves it and knows better
                    self._pointer = (x, y)
            elif x + width > self.width or y + height > self.height:
                raise ValueError("it sent a part outside the screen")
            elif encoding == _RAW:
                data = self._read(width * height * 4)
                new = np.frombuffer(data, np.uint8).reshape(height, width, 4)
                boxes.extend(self._store(x, y, new))
            elif encoding == _COPY:
                from_x, from_y = self._unpack(">HH")
                if from_x + width > self.width or from_y + height > self.height:
                    raise ValueError("it copied from outside the screen")
                part = self._fb[from_y : from_y + height, from_x : from_x + width].copy()
                boxes.extend(self._store(x, y, part))
            else:
                raise ValueError(f"unknown encoding {encoding}")
        with self._changed:
            # The time at which all of it is in the picture: an update can take long to arrive,
            # and a picture taken meanwhile does not show it.
            now = time.monotonic()
            if self._first.is_set():
                self._changes.extend(Change(now, box) for box in boxes)
            self._changed.notify_all()
        if not self._first.is_set() and not self._missing.any():
            self._first.set()
        self._ask(incremental=not resized)

    def _store(self, x: int, y: int, new: Picture) -> list[Box]:
        height, width = new.shape[:2]
        if not self._first.is_set():
            self._missing[y : y + height, x : x + width] = False
        old = self._fb[y : y + height, x : x + width]
        differs = (new[..., :3] != old[..., :3]).any(axis=2)
        if not differs.any():
            return []
        rows = np.flatnonzero(differs.any(axis=1))
        columns = np.flatnonzero(differs.any(axis=0))
        with self._changed:
            self._fb[y : y + height, x : x + width] = new
        return [
            Box(
                x + int(columns[0]),
                y + int(rows[0]),
                x + int(columns[-1]) + 1,
                y + int(rows[-1]) + 1,
                int(differs.sum()),
            )
        ]

    def _resize(self, width: int, height: int) -> Box:
        new = np.zeros((height, width, 4), np.uint8)
        rows, columns = min(height, self.height), min(width, self.width)
        with self._changed:
            new[:rows, :columns] = self._fb[:rows, :columns]
            self._fb, self.width, self.height = new, width, height
            self._missing = np.ones((height, width), bool)
        return Box(0, 0, width, height, width * height)

    def _read_pointer(self, hot_x: int, hot_y: int, width: int, height: int) -> None:
        pixels = np.frombuffer(self._read(width * height * 4), np.uint8)
        bits = np.frombuffer(self._read((width + 7) // 8 * height), np.uint8)
        mask = np.unpackbits(bits.reshape(height, -1), axis=1)[:, :width] if width * height else bits
        self._shape = _PointerShape(
            pixels.reshape(height, width, 4)[..., 2::-1],
            mask.reshape(height, width).astype(bool),
            hot_x,
            hot_y,
        )

    # -- what a script can see ------------------------------------------------------

    @property
    def pointer(self) -> tuple[int, int] | None:
        """Where the mouse pointer is, or None when the screen has not said and nothing moved it."""
        return self._pointer

    def picture(self, *, pointer: bool = False) -> Picture:
        """
        The screen now. The screen server leaves the mouse pointer out; with
        ``pointer=True`` it is drawn in. Compare pictures without it.
        """
        self.check()
        with self._changed:
            picture = self._fb[..., 2::-1].copy()
        if pointer and self._pointer is not None:
            _draw_pointer(picture, self._shape or _ARROW, *self._pointer)
        return picture

    def changes_since(
        self,
        since: float,
        *,
        ignore: tuple[int, int, int, int] | None = None,
        min_pixels: int = 1,
    ) -> list[Change]:
        """Changes from ``since`` on (``time.monotonic()``), without those fully inside ``ignore``."""
        with self._changed:
            return [
                change
                for change in self._changes
                if change.at >= since
                and change.box.pixels >= min_pixels
                and not (ignore and change.box.inside(ignore))
            ]

    def forget_changes_before(self, moment: float) -> None:
        """Drop old changes. Otherwise the newest 100,000 are kept."""
        with self._changed:
            while self._changes and self._changes[0].at < moment:
                self._changes.popleft()

    def wait_until_quiet(self, since: float, *, quiet: float = 0.35, most: float = 3.0) -> None:
        """Wait until nothing has changed for ``quiet`` seconds, at most ``most`` after ``since``."""
        end = since + most
        ready = since + 0.5
        with self._changed:
            while True:
                self.check()
                now = time.monotonic()
                last = self._changes[-1].at if self._changes else since
                wake = min(end, max(ready, max(last, since) + quiet))
                if now >= wake:
                    return
                self._changed.wait(wake - now)

    def wait_for_change(self, since: float, *, most: float, min_pixels: int = 20) -> Change | None:
        """
        Wait for a change after ``since``, until ``most`` seconds from now.

        What was already moving by itself before ``since``, such as a blinking caret, does
        not count.
        """
        moving = self.moving_before(since)
        end = time.monotonic() + most
        with self._changed:
            while True:
                self.check()
                for change in self._changes:
                    if (
                        change.at > since
                        and change.box.pixels >= min_pixels
                        and not any(change.box.inside(area) for area in moving)
                    ):
                        return change
                left = end - time.monotonic()
                if left <= 0:
                    return None
                self._changed.wait(left)

    def moving_before(
        self, moment: float, *, seconds: float = 2.0
    ) -> list[tuple[int, int, int, int]]:
        """
        The places that move by themselves: small ones, at most a hundredth of the screen,
        that changed more than once in the ``seconds`` before ``moment``. With a narrow edge.

        A page that was drawn just before is not one of them: what appears on it is new.
        """
        most = self.width * self.height / 100
        with self._changed:
            small = [
                change
                for change in self._changes
                if moment - seconds < change.at <= moment and change.box.area <= most
            ]
        return [
            (one.box.x0 - 4, one.box.y0 - 4, one.box.x1 + 4, one.box.y1 + 4)
            for one in small
            if any(other.at != one.at and other.box.meets(one.box) for other in small)
        ]

    # -- the mouse ------------------------------------------------------------------

    def _point(self, x: int, y: int, buttons: int) -> None:
        self._moved = True
        self._pointer = (x, y)
        self._send(struct.pack(">BBHH", 5, buttons, x, y))

    def _let_go(self) -> None:
        with contextlib.suppress(ScreenLostError):
            self._point(*(self._pointer or (0, 0)), 0)

    def _inside(self, x: int, y: int) -> None:
        self.check()
        if not (0 <= x < self.width and 0 <= y < self.height):
            raise ValueError(
                f"({x}, {y}) is outside the screen, which is {self.width} x {self.height}."
            )

    def _glide(self, x: int, y: int, seconds: float, buttons: int = 0) -> None:
        from_x, from_y = self._pointer or (x, y)
        steps = max(2, int(seconds / 0.012))
        for step in range(1, steps + 1):
            part = step / steps
            part = part * part * (3 - 2 * part)
            self._point(
                round(from_x + (x - from_x) * part), round(from_y + (y - from_y) * part), buttons
            )
            time.sleep(seconds / steps)

    def move(self, x: int, y: int, *, seconds: float = 0.25) -> float:
        """Move the pointer. Returns the time it set off."""
        self._inside(x, y)
        began = time.monotonic()
        self._glide(x, y, seconds)
        return began

    def click(
        self, x: int, y: int, *, button: str = "left", double: bool = False, hold: Sequence[str] = ()
    ) -> float:
        """Move to a point and click. Returns the time the button went down."""
        self._inside(x, y)
        mask = 1 << (BUTTONS[button] - 1)
        held = held_keys(hold)
        self._glide(x, y, 0.12)
        with self._holding(held):
            pressed = time.monotonic()
            for again in range(2 if double else 1):
                if again:
                    time.sleep(0.08)
                try:
                    self._point(x, y, mask)
                    time.sleep(0.05)
                finally:
                    self._let_go()
        self.check()
        return pressed

    def drag(self, x0: int, y0: int, x1: int, y1: int, *, hold: Sequence[str] = ()) -> float:
        """Press the left button at one point and let go at another. Returns the time it went down."""
        self._inside(x0, y0)
        self._inside(x1, y1)
        held = held_keys(hold)
        self._glide(x0, y0, 0.12)
        with self._holding(held):
            pressed = time.monotonic()
            try:
                self._point(x0, y0, 1)
                time.sleep(0.08)
                self._glide(x1, y1, 0.5, 1)
                time.sleep(0.1)
            finally:
                self._let_go()
        self.check()
        return pressed

    def scroll(self, x: int, y: int, notches: int, *, hold: Sequence[str] = ()) -> float:
        """Turn the wheel at a point. Positive is down. Returns the time of the first turn."""
        self._inside(x, y)
        held = held_keys(hold)
        self._glide(x, y, 0.12)
        with self._holding(held):
            turned = time.monotonic()
            for _ in range(abs(notches)):
                try:
                    self._point(x, y, _WHEEL_DOWN if notches > 0 else _WHEEL_UP)
                finally:
                    self._let_go()
                time.sleep(0.03)
        self.check()
        return turned

    # -- the keyboard ---------------------------------------------------------------

    def _key(self, code: int, *, down: bool) -> None:
        self._send(struct.pack(">BBxxI", 4, int(down), code))

    @contextlib.contextmanager
    def _holding(self, codes: Sequence[int]) -> Iterator[None]:
        down: list[int] = []
        try:
            for code in codes:
                down.append(code)
                self._key(code, down=True)
            yield
        finally:
            for code in reversed(down):
                with contextlib.suppress(ScreenLostError):
                    self._key(code, down=False)

    def press(self, keys: str) -> float:
        """Press one key or a combination such as ``"ctrl+shift+t"``. Returns the time."""
        codes = chord(keys)
        self.check()
        pressed = time.monotonic()
        with self._holding(codes):
            time.sleep(0.03)
        self.check()
        return pressed

    def type(self, text: str) -> float:
        """Type a text as a person does. A newline is Enter. Returns the time of the first key."""
        codes = strokes(text)
        self.check()
        started = time.monotonic()
        for stroke in codes:
            with self._holding(stroke):
                time.sleep(0.03)
            time.sleep(0.03)
        self.check()
        return started


def _connect(path: Path, timeout: float) -> socket.socket:
    try:
        is_socket = stat.S_ISSOCK(path.stat().st_mode)
    except OSError:
        is_socket = False
    if not is_socket:
        raise ScreenLostError(f"{path} is not a socket file. A network address is not accepted.")
    connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    connection.settimeout(timeout)
    folder = os.open(path.resolve().parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        # A socket address holds 107 bytes; the folder's number keeps a long path short.
        connection.connect(f"/proc/self/fd/{folder}/{path.resolve().name}")
    except OSError as error:
        connection.close()
        raise ScreenLostError(f"Nothing answers at {path}: {error}") from error
    finally:
        os.close(folder)
    return connection


def _draw_pointer(picture: Picture, shape: _PointerShape, x: int, y: int) -> None:
    height, width = shape.mask.shape
    left, top = x - shape.hot_x, y - shape.hot_y
    x0, y0 = max(left, 0), max(top, 0)
    x1, y1 = min(left + width, picture.shape[1]), min(top + height, picture.shape[0])
    if x0 >= x1 or y0 >= y1:
        return
    part = (slice(y0 - top, y1 - top), slice(x0 - left, x1 - left))
    mask = shape.mask[part]
    picture[y0:y1, x0:x1][mask] = shape.pixels[part][mask]


def _arrow() -> _PointerShape:
    """A black arrow with a white edge, until the screen sends the shape of its own."""
    size = 16
    rows, columns = np.indices((size, size))
    mask = (columns <= rows) & (columns + rows < size + 4)
    inner = (columns >= 1) & (columns < rows - 1) & (columns + rows < size + 2)
    pixels = np.full((size, size, 3), 255, np.uint8)
    pixels[inner] = 0
    return _PointerShape(pixels, mask, 0, 0)


_ARROW = _arrow()

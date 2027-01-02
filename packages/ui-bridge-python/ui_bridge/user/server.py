"""
The server between a model and a screen: MCP over stdio, one JSON message per line.

The model gets nine tools and nothing else. Every picture carries a code, and an
input is only done when it names the newest one: a model that sends three inputs in
one message has not seen what the first one did.
"""

from __future__ import annotations

import base64
import io
import json
import secrets
import time
from typing import IO, Any

import numpy as np
from PIL import Image

from .compare import around, small, to_json, unlike
from .keys import UnknownKeyError, chord, strokes
from .record import FRAMES, Run
from .screen import MOST_CHANGES, Change, Picture, RemoteScreen, ScreenLostError
from .tools import INPUTS, BadValueError, checked, perform, target, tools

_PROTOCOLS = ("2025-06-18", "2024-11-05")  # 2025-03-26 would need batches
_LOOK_FIRST = "Look first. This input was not done, because it does not name the newest picture."
_CODE_SIGNS = "abcdefghjkmnpqrstuvwxyz23456789"


class _RefusedError(Exception):
    """A call that is not done. ``reason`` is one of a few fixed words and may be published."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


class _Pending:
    """An input whose changes are still being watched."""

    def __init__(
        self,
        n: int,
        called: float,
        place: tuple[int, int] | None,
        moving: list[tuple[int, int, int, int]],
    ) -> None:
        self.n = n
        self.called = called
        self.began = called  # when the button or the key went down
        self.place = place
        self.moving = moving


class Session:
    """One model at one screen. :meth:`call` does one tool call and writes it down."""

    def __init__(self, screen: RemoteScreen, run: Run) -> None:
        self._screen = screen
        self._run = run
        self._start = time.monotonic()
        self._answered = self._start
        self._n = 0
        self._code: str | None = None
        self._codes: set[str] = set()
        self._shown_at = self._start
        self._shown: Picture = screen.picture()
        self._pending: _Pending | None = None
        self._seen: list[Any] = []
        self._reported = False
        self.lost = False
        run.write(event="start", t=0.0, width=screen.width, height=screen.height)

    def _t(self, moment: float | None = None) -> float:
        return round((time.monotonic() if moment is None else moment) - self._start, 3)

    def tools(self) -> list[dict[str, Any]]:
        return tools(self._screen.width, self._screen.height)

    def call(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        """One tool call. Always an answer, never an exception of its own."""
        try:
            self._screen.check()
            values = self._allowed(name, args)
            return self._do(name, values)
        except _RefusedError as refusal:
            self._run.write(
                event="refused",
                t=self._t(),
                tool=name,
                reason=refusal.reason,
                message=str(refusal),
                args=args,
            )
            return _answer(str(refusal), error=True)
        except ScreenLostError as error:
            self.lost = True
            self._run.write(event="failed", n=self._n, t=self._t(), reason="screen_lost")
            return _answer(f"{error}. Nothing can be seen or done any more.", error=True)
        except Exception as error:  # the model's side must get an answer, and the log a line
            self._run.write(
                event="failed", n=self._n, t=self._t(), reason="error", message=repr(error)
            )
            return _answer("That failed halfway. Look at the screen before you go on.", error=True)
        finally:
            self._answered = time.monotonic()

    def _allowed(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        tool = next((tool for tool in self.tools() if tool["name"] == name), None)
        if self._reported:
            raise _RefusedError("after_report", "The task has ended with your report.")
        if tool is None:
            raise _RefusedError("unknown_tool", "There is no such tool.")
        if name in INPUTS:
            size = (self._screen.height, self._screen.width)
            if (
                self._code is None
                or args.get("picture") != self._code
                or size != self._shown.shape[:2]
            ):
                raise _RefusedError("stale_picture", _LOOK_FIRST)
        try:
            values = checked(tool, args)
            if name == "type":
                strokes(values["text"])
            elif name == "key" and not chord(values["keys"]):
                raise BadValueError("keys is empty.")
        except UnknownKeyError as error:
            raise _RefusedError("unknown_key", f"{error} Nothing was pressed.") from error
        except BadValueError as error:
            raise _RefusedError("bad_value", f"{error} Nothing was done.") from error
        return values

    def _do(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        called = time.monotonic()
        if name in INPUTS:
            self._finish_pending()
        self._n += 1
        thinking = round(called - self._answered, 3)
        # Before the input: a run that is stopped here keeps the line.
        line: dict[str, Any] = {"thinking_s": thinking, "tool": name, "args": args}
        aim = target(args)
        if aim is not None:  # so that a replay does not click on something else
            line["aimed_at"] = to_json(around(self._shown, *aim))
        self._run.write(event="call", n=self._n, t=self._t(called), **line)
        if name == "report":
            self._reported = True
            return _answer("Thank you. The task has ended.")
        if name == "look":
            return self._show(None)
        if name == "wait":
            return self._wait(args)
        self._code = None  # when the input fails halfway, only a new look helps
        before = self._screen.picture()
        place = (args["x"], args["y"]) if name == "click" else None
        pending = _Pending(self._n, called, place, self._screen.moving_before(called))
        self._pending = pending
        pending.began = perform(self._screen, name, args)
        self._screen.wait_until_quiet(time.monotonic())
        return self._show(before)

    def _wait(self, args: dict[str, Any]) -> dict[str, Any]:
        seconds = args["seconds"]
        began = time.monotonic()
        if not args.get("until_screen_changes"):
            while (left := began + seconds - time.monotonic()) > 0:
                self._screen.check()
                time.sleep(min(left, 0.5))
            return self._show(None)
        change = self._screen.wait_for_change(self._shown_at, most=seconds)
        if change is None:
            moved = _changed(self._shown, self._screen.picture()) > 0
            what = "Only something that was already moving changed" if moved else "Nothing changed"
            return self._show(None, f"{what} in {seconds:g} seconds.")
        self._screen.wait_until_quiet(time.monotonic())
        return self._show(None, f"The screen changed after {max(0.0, change.at - began):.1f} s.")

    def _show(self, before: Picture | None, text: str = "") -> dict[str, Any]:
        """Give the model a new picture with a new code, and write down what it shows."""
        # A little early, for a change that has arrived but is not in the picture yet.
        shown_at = time.monotonic() - 0.1
        picture = self._screen.picture(pointer=True)
        bare = self._screen.picture()
        image = io.BytesIO()
        Image.fromarray(picture).save(image, "PNG")
        frame = f"{FRAMES}/{self._n:04d}.png"
        with self._run.create(frame) as file:
            file.write(image.getvalue())
        copy = small(bare)
        number, seen_before = self._recognise(copy)
        line: dict[str, Any] = {"frame": frame, "screen": number, "seen_before": seen_before}
        if before is not None:
            line["changed"] = _changed(before, bare)
        code = self._new_code()
        self._run.write(
            event="seen", n=self._n, t=self._t(shown_at), code=code, small=to_json(copy), **line
        )
        self._code, self._shown_at, self._shown = code, shown_at, bare
        answer = _answer(f"{text} This is picture {code}.".strip())
        answer["content"].insert(
            0,
            {
                "type": "image",
                "data": base64.b64encode(image.getvalue()).decode(),
                "mimeType": "image/png",
            },
        )
        return answer

    def _new_code(self) -> str:
        while True:
            code = "".join(secrets.choice(_CODE_SIGNS) for _ in range(5))
            if code not in self._codes:
                self._codes.add(code)
                return code

    def _recognise(self, copy: Any) -> tuple[int, bool]:
        for number, seen in enumerate(self._seen):
            if unlike(copy, seen) < 0.02:
                return number, True
        self._seen.append(copy)
        return len(self._seen) - 1, False

    def _finish_pending(self) -> None:
        """Write down every change since the last input. Called at the next one and at the end."""
        pending, self._pending = self._pending, None
        if pending is None:
            return
        changes = self._screen.changes_since(pending.called)
        answers = [c for c in changes if c.at >= pending.began]  # not what the way there did
        effects = [c for c in answers if _is_effect(c, pending)]

        def after(change: Change) -> int:
            return round((change.at - pending.began) * 1000)

        self._run.write(
            event="changes",
            n=pending.n,
            t=self._t(),
            first_pixel_ms=after(answers[0]) if answers else None,
            first_effect_ms=after(effects[0]) if effects else None,
            last_change_ms=after(answers[-1]) if answers else None,
            changes=[[after(c), *c.box] for c in changes],
            cut=len(changes) >= MOST_CHANGES,  # older ones were dropped
        )
        self._screen.forget_changes_before(time.monotonic() - 5)

    def end(self, reason: str) -> None:
        """Write the last lines. The run ends here, however it ends."""
        self._finish_pending()
        self._run.write(event="end", t=self._t(), reason=reason)
        self._run.close()


def _is_effect(change: Change, pending: _Pending) -> bool:
    """Not the button that was pressed, not a caret, and not what moved by itself before."""
    if pending.place is not None:
        x, y = pending.place
        if change.box.inside((x - 90, y - 26, x + 90, y + 26)):
            return False
    return change.box.pixels >= 20 and not any(change.box.inside(area) for area in pending.moving)


def _changed(before: Picture, after: Picture) -> float:
    if before.shape != after.shape:
        return 1.0
    differs = np.abs(after.astype(np.int16) - before.astype(np.int16)).max(axis=2) > 8
    return round(float(differs.mean()), 4)


def _answer(text: str, *, error: bool = False) -> dict[str, Any]:
    answer: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if error:
        answer["isError"] = True
    return answer


def _respond(session: Session, message: Any) -> dict[str, Any] | None:
    if not isinstance(message, dict) or not isinstance(message.get("method"), str):
        if isinstance(message, dict) and ("result" in message or "error" in message):
            return None
        return {"id": None, "error": {"code": -32600, "message": "not a request"}}
    if "id" not in message:
        return None  # a notification
    method, params = message["method"], message.get("params") or {}
    answer: dict[str, Any] = {"id": message["id"]}
    if not isinstance(params, dict):
        answer["error"] = {"code": -32602, "message": "params must be an object"}
    elif method == "initialize":
        asked = params.get("protocolVersion")
        answer["result"] = {
            "protocolVersion": asked if asked in _PROTOCOLS else _PROTOCOLS[0],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "computer", "version": "1"},
        }
    elif method == "ping":
        answer["result"] = {}
    elif method == "tools/list":
        answer["result"] = {"tools": session.tools()}
    elif method == "tools/call":
        name, args = params.get("name"), params.get("arguments") or {}
        if isinstance(name, str) and isinstance(args, dict):
            answer["result"] = session.call(name, args)
        else:
            answer["error"] = {"code": -32602, "message": "name and arguments are needed"}
    else:
        answer["error"] = {"code": -32601, "message": "unknown method"}
    return answer


def serve(screen: RemoteScreen, run: Run, requests: IO[bytes], answers: IO[bytes]) -> bool:
    """
    Answer requests until they end. False when the connection to the screen broke.

    After a break every call still gets an answer that says so, until the model's side
    hangs up.
    """
    session = Session(screen, run)
    reason = "stopped"
    try:
        for line in requests:
            if not line.strip():
                continue
            try:
                message = json.loads(line)
            except (ValueError, RecursionError):
                answer: dict[str, Any] | None = {
                    "id": None,
                    "error": {"code": -32700, "message": "not JSON"},
                }
            else:
                answer = _respond(session, message)
            if answer is not None:
                answers.write(json.dumps({"jsonrpc": "2.0", **answer}).encode() + b"\n")
                answers.flush()
        try:
            screen.check()
        except ScreenLostError:
            session.lost = True
        reason = "screen_lost" if session.lost else "closed"
    finally:
        session.end(reason)
    return not session.lost

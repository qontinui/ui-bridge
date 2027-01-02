"""
The real command, used as a model session uses it, in front of the imitation.

What an input did is read at the imitation: the bytes that arrived there.
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import re
import signal
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from ui_bridge.user.record import published, read_log

from .imitation import Imitation

COMMAND = Path(sys.executable).with_name("ui-bridge-user")
RED = (200, 10, 20)


class Model:
    """The model's side: sends requests, reads answers, remembers the newest picture's code."""

    def __init__(self, imitation: Imitation, run: Path) -> None:
        self.imitation = imitation
        self.run = run
        self.code = ""
        self._id = 0
        self.process = subprocess.Popen(
            [COMMAND, "serve", "--socket", imitation.path, "--run", run],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.ask("initialize", protocolVersion="2025-06-18")

    def send(self, *requests: tuple[str, dict[str, Any]]) -> None:
        """Write requests in one piece, as a client does with the calls of one message."""
        lines = b""
        for method, params in requests:
            self._id += 1
            message = {"jsonrpc": "2.0", "id": self._id, "method": method, "params": params}
            lines += json.dumps(message).encode() + b"\n"
        assert self.process.stdin is not None
        self.process.stdin.write(lines)
        self.process.stdin.flush()

    def read(self) -> dict[str, Any]:
        assert self.process.stdout is not None
        answer: dict[str, Any] = json.loads(self.process.stdout.readline())
        return answer

    def ask(self, method: str, **params: Any) -> dict[str, Any]:
        self.send((method, params))
        answer = self.read()
        assert answer["id"] == self._id
        result: dict[str, Any] = answer["result"]
        return result

    def call(self, name: str, **args: Any) -> dict[str, Any]:
        result = self.ask("tools/call", name=name, arguments=args)
        self.code = code_in(result) or self.code
        return result

    def act(self, name: str, **args: Any) -> dict[str, Any]:
        """A call that names the newest picture."""
        return self.call(name, picture=self.code, **args)

    def hang_up(self) -> int:
        """End the session. Afterwards everything it sent has been read at the imitation."""
        assert self.process.stdin is not None
        self.process.stdin.close()
        code = self.process.wait(20)
        self.imitation.wait(lambda: not self.imitation.connected)
        return code


def text_of(result: dict[str, Any]) -> str:
    return " ".join(part["text"] for part in result["content"] if part["type"] == "text")


def code_in(result: dict[str, Any]) -> str | None:
    found = re.search(r"This is picture (\w+)\.", text_of(result))
    return found[1] if found else None


def image_of(result: dict[str, Any]) -> Any:
    (data,) = [part["data"] for part in result["content"] if part["type"] == "image"]
    return Image.open(io.BytesIO(base64.b64decode(data)))


def lines(run: Path, event: str) -> list[dict[str, Any]]:
    return [line for line in read_log(run) if line["event"] == event]


@pytest.fixture
def start(imitation: Imitation, tmp_path: Path) -> Iterator[Callable[[], Model]]:
    started: list[Model] = []

    def _start() -> Model:
        started.append(Model(imitation, tmp_path / f"run{len(started)}"))
        return started[-1]

    yield _start
    for model in started:
        model.process.kill()
        model.process.wait()
        for pipe in (model.process.stdin, model.process.stdout, model.process.stderr):
            assert pipe is not None
            with contextlib.suppress(OSError):
                pipe.close()


@pytest.fixture
def model(start: Callable[[], Model]) -> Model:
    return start()


# -- what it offers ---------------------------------------------------------------------


def test_exactly_nine_tools_and_none_takes_the_name_of_an_element(model: Model) -> None:
    offered = {tool["name"]: tool["inputSchema"] for tool in model.ask("tools/list")["tools"]}
    assert {name: set(schema["properties"]) for name, schema in offered.items()} == {
        "look": set(),
        "click": {"picture", "x", "y", "button", "double", "hold", "expect"},
        "move": {"picture", "x", "y"},
        "drag": {"picture", "x0", "y0", "x1", "y1", "hold", "expect"},
        "scroll": {"picture", "x", "y", "notches", "hold"},
        "type": {"picture", "text", "expect"},
        "key": {"picture", "keys", "expect"},
        "wait": {"seconds", "until_screen_changes", "for_what"},
        "report": {"picture", "outcome", "where_things_stand", "moments_that_cost_you"},
    }
    for name, schema in offered.items():
        assert ("picture" in schema["required"]) == (name not in ("look", "wait"))
    assert offered["click"]["properties"]["x"]["maximum"] == 319
    assert offered["click"]["properties"]["y"]["maximum"] == 199


def test_it_answers_the_protocol(model: Model) -> None:
    assert model.ask("ping") == {}
    assert model.process.stdin is not None
    model.process.stdin.write(b'not json\n[1]\n' + b"[" * 100_000 + b'\n{"jsonrpc":"2.0","method":"notifications/x"}\n')
    model.send(("no/such", {}), ("tools/call", {"name": 3}))
    assert [model.read()["error"]["code"] for _ in range(5)] == [
        -32700,
        -32600,
        -32700,
        -32601,
        -32602,
    ]


# -- the newest picture -----------------------------------------------------------------


def test_of_three_inputs_in_one_message_only_the_first_is_done(
    imitation: Imitation, model: Model
) -> None:
    model.call("look")
    model.send(
        *(
            ("tools/call", {"name": "click", "arguments": click})
            for click in (
                {"picture": model.code, "x": x, "y": 20, "expect": "it opens"} for x in (10, 20, 30)
            )
        )
    )
    first, second, third = (model.read()["result"] for _ in range(3))
    assert code_in(first) not in (None, model.code)
    for refused in (second, third):
        assert refused["isError"]
        assert "Look first" in text_of(refused)
        assert code_in(refused) is None
        assert [part["type"] for part in refused["content"]] == ["text"]
    assert model.hang_up() == 0
    assert imitation.presses == [(1, 10, 20)]
    assert [line["reason"] for line in lines(model.run, "refused")] == ["stale_picture"] * 2


def test_three_inputs_that_each_name_the_newest_picture_are_all_done(
    imitation: Imitation, model: Model
) -> None:
    model.call("look")
    for x in (10, 20, 30):
        model.act("click", x=x, y=20, expect="it opens")
    assert model.hang_up() == 0
    assert imitation.presses == [(1, 10, 20), (1, 20, 20), (1, 30, 20)]
    assert lines(model.run, "refused") == []


INPUTS: list[tuple[str, dict[str, Any]]] = [
    ("click", {"x": 1, "y": 1, "expect": ""}),
    ("move", {"x": 1, "y": 1}),
    ("drag", {"x0": 1, "y0": 1, "x1": 9, "y1": 9, "expect": ""}),
    ("scroll", {"x": 1, "y": 1, "notches": 1}),
    ("type", {"text": "a", "expect": ""}),
    ("key", {"keys": "a", "expect": ""}),
    ("report", {"outcome": "done", "where_things_stand": "", "moments_that_cost_you": []}),
]


def test_every_input_needs_the_code(imitation: Imitation, model: Model) -> None:
    for name, args in INPUTS:  # before any picture
        assert "Look first" in text_of(model.call(name, **args))
    model.call("look")
    old = model.code
    model.call("wait", seconds=0.5, for_what="nothing")
    assert model.code != old
    for name, args in INPUTS:
        assert "Look first" in text_of(model.call(name, **args))
        assert "Look first" in text_of(model.call(name, picture=old, **args))
    assert imitation.events == []
    for name, args in INPUTS:
        assert "isError" not in model.act(name, **args), name


def test_after_the_report_nothing_is_done(imitation: Imitation, model: Model) -> None:
    model.call("look")
    model.act("report", outcome="done", where_things_stand="Open.", moments_that_cost_you=[])
    for name in ("look", "click", "report"):
        assert "ended" in text_of(model.act(name))
    assert imitation.events == []
    assert [line["reason"] for line in lines(model.run, "refused")] == ["after_report"] * 3


def test_a_picture_of_another_size_is_not_the_newest(imitation: Imitation, model: Model) -> None:
    model.call("look")
    imitation.resize(300, 190)


    def rightmost() -> int:
        (click,) = [t for t in model.ask("tools/list")["tools"] if t["name"] == "click"]
        found: int = click["inputSchema"]["properties"]["x"]["maximum"]
        return found

    imitation.wait(lambda: rightmost() == 299)
    assert "Look first" in text_of(model.act("click", x=1, y=1, expect=""))
    assert image_of(model.call("look")).size == (300, 190)
    model.act("click", x=299, y=189, expect="")
    model.hang_up()
    assert imitation.presses == [(1, 299, 189)]


# -- values -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "args", "says"),
    [
        ("click", {"x": 320, "y": 1, "expect": ""}, "0 to 319"),
        ("click", {"x": 1, "y": -1, "expect": ""}, "0 to 199"),
        ("click", {"x": "1", "y": 1, "expect": ""}, "integer"),
        ("click", {"x": True, "y": 1, "expect": ""}, "integer"),
        ("click", {"x": 1.5, "y": 1, "expect": ""}, "integer"),
        ("click", {"x": 1, "y": 1}, "expect is missing"),
        ("click", {"x": 1, "y": 1, "expect": "", "element": "Save"}, "takes no 'element'"),
        ("click", {"x": 1, "y": 1, "expect": "", "button": "fourth"}, "one of"),
        ("click", {"x": 1, "y": 1, "expect": "", "hold": ["a"]}, "one of"),
        ("drag", {"x0": 1, "y0": 1, "x1": 1, "y1": 200, "expect": ""}, "0 to 199"),
        ("scroll", {"x": 1, "y": 1, "notches": 16}, "-15 to 15"),
        ("type", {"text": "a" * 2001, "expect": ""}, "2000"),
        ("type", {"text": "ab\x07", "expect": ""}, "U+0007"),
        ("key", {"keys": "ctrl+entre", "expect": ""}, "pagedown"),
    ],
)
def test_a_wrong_value_sends_nothing_and_can_be_corrected(
    imitation: Imitation, model: Model, name: str, args: dict[str, Any], says: str
) -> None:
    model.call("look")
    refused = model.act(name, **args)
    assert refused["isError"]
    assert says in text_of(refused)
    assert imitation.events == []
    model.act("key", keys="a", expect="")  # the same code still works
    model.hang_up()
    assert imitation.keys_down == [0x61]


@pytest.mark.parametrize(
    "args", [{}, {"seconds": 0.1}, {"seconds": 301}, {"seconds": float("nan")}]
)
def test_wait_takes_at_most_five_minutes(model: Model, args: dict[str, Any]) -> None:
    assert model.call("wait", for_what="", **args)["isError"]


# -- pictures, waiting, the log ---------------------------------------------------------


def test_the_model_sees_what_its_input_did_with_the_pointer_in_it(
    imitation: Imitation, model: Model
) -> None:
    imitation.on_event = lambda event: (
        imitation.paint(200, 100, 40, 30, RED) if event[:2] == ("pointer", 1) else None
    )
    model.call("look")
    picture = image_of(model.act("click", x=50, y=60, expect="a red box"))
    assert picture.size == (320, 200)
    assert picture.getpixel((210, 110)) == RED
    assert picture.getpixel((51, 63)) != (90, 90, 90)  # the pointer
    model.hang_up()
    (seen,) = [line for line in lines(model.run, "seen") if line["n"] == 2]
    assert seen["changed"] == round(40 * 30 / (320 * 200), 4)  # without the pointer
    (changes,) = lines(model.run, "changes")
    (change,) = changes["changes"]
    assert change[1:] == [200, 100, 240, 130, 1200]
    assert 0 <= change[0] < 2000
    assert changes["first_effect_ms"] == change[0]


def test_what_the_way_to_a_place_changes_is_written_down(
    imitation: Imitation, model: Model
) -> None:
    seen = []

    def hover(event: tuple[str, int, int, int]) -> None:
        if event[0] == "pointer" and event[2] > 50 and not seen:
            seen.append(event)
            imitation.paint(100, 100, 30, 30, RED)

    imitation.on_event = hover
    model.call("look")
    model.act("move", x=10, y=10)
    model.act("click", x=200, y=150, expect="")
    model.hang_up()
    first, second = lines(model.run, "changes")
    assert first["changes"] == []
    assert [change[1:] for change in second["changes"]] == [[100, 100, 130, 130, 900]]
    if second["changes"][0][0] < 0:  # before the button went down; a slow machine paints later
        assert second["first_effect_ms"] is None


def test_a_change_after_the_answer_still_belongs_to_the_input(
    imitation: Imitation, model: Model
) -> None:
    model.call("look")
    model.act("click", x=50, y=60, expect="")
    imitation.paint(0, 0, 30, 30, RED)
    model.call("wait", seconds=0.5, for_what="")
    assert lines(model.run, "changes") == []  # written when the next input comes
    model.act("key", keys="a", expect="")
    (changes,) = lines(model.run, "changes")
    assert changes["n"] == 2
    assert [change[1:] for change in changes["changes"]] == [[0, 0, 30, 30, 900]]


def test_waiting_ends_when_the_screen_changes(imitation: Imitation, model: Model) -> None:
    model.call("look")
    model.send(
        ("tools/call", {"name": "wait", "arguments": {"until_screen_changes": True, "for_what": ""}})
    )
    with pytest.raises(subprocess.TimeoutExpired):
        model.process.wait(1)
    imitation.paint(0, 0, 30, 30, RED)
    answer = model.read()["result"]
    assert "The screen changed after" in text_of(answer)
    assert image_of(answer).getpixel((5, 5)) == RED


def test_a_change_before_the_wait_began_is_not_missed(imitation: Imitation, model: Model) -> None:
    model.call("look")
    imitation.paint(0, 0, 30, 30, RED)
    model.ask("ping")
    answer = model.call("wait", seconds=60, until_screen_changes=True, for_what="")
    assert "changed after 0." in text_of(answer)


def test_waiting_for_a_change_that_does_not_come(model: Model) -> None:
    model.call("look")
    answer = model.call("wait", seconds=0.5, until_screen_changes=True, for_what="")
    assert "Nothing changed in 0.5 seconds" in text_of(answer)
    assert code_in(answer)


def test_a_stopped_run_keeps_its_last_input(
    imitation: Imitation, start: Callable[[], Model]
) -> None:
    for how in (signal.SIGKILL, signal.SIGTERM):
        model = start()
        model.call("look")
        before = len(imitation.events)
        text = {"picture": model.code, "text": "a" * 2000, "expect": ""}
        model.send(("tools/call", {"name": "type", "arguments": text}))
        imitation.wait(lambda before=before: len(imitation.events) > before + 20)  # type: ignore[misc]
        model.process.send_signal(how)
        assert model.process.wait(20) != 0
        imitation.wait(lambda: not imitation.connected)
        assert lines(model.run, "call")[-1]["args"]["text"] == "a" * 2000
        if how == signal.SIGTERM:  # it can still tidy up
            assert imitation.keys.count((0x61, True)) == imitation.keys.count((0x61, False))
            assert [line["event"] for line in read_log(model.run)][-2:] == ["changes", "end"]
        else:
            imitation.events.clear()


def test_when_the_screen_is_lost_every_call_says_so(imitation: Imitation, model: Model) -> None:
    model.call("look")
    imitation.hang_up()
    for name in ("wait", "look", "click"):
        args = {"seconds": 5, "for_what": ""} if name == "wait" else {}
        answer = model.call(name, **args)
        assert answer["isError"]
        assert "connection to the screen broke" in text_of(answer)
        assert all(part["type"] == "text" for part in answer["content"])
    assert model.hang_up() == 1
    assert read_log(model.run)[-1]["reason"] == "screen_lost"


def test_a_screen_lost_after_the_last_call_ends_with_an_error(
    imitation: Imitation, model: Model
) -> None:
    model.call("look")
    imitation.hang_up()
    imitation.wait(lambda: not imitation.connected)
    assert model.hang_up() == 1


# -- what may leave the folder ----------------------------------------------------------

MARKER = "Zanzibar4711"


def test_nothing_the_model_wrote_is_in_the_published_record(
    imitation: Imitation, model: Model
) -> None:
    # Each key paints a letter of its own width, as a page does.
    imitation.on_event = lambda event: (
        imitation.paint(event[1] % 97, 50, 7 + event[1] % 31, 11, (event[1] % 251, 0, 0))
        if event[0] == "key" and event[2]
        else None
    )
    model.call("look")
    model.act("type", text=MARKER, expect=MARKER)
    model.act("type", text=MARKER, expect="")
    for sign in MARKER:
        model.act("key", keys=sign, expect=MARKER)
    model.call("wait", seconds=0.5, for_what=MARKER)
    model.act("click", x=1, y=2, expect=MARKER, hold=["ctrl"])
    # refused, each with the marker in another place
    model.act("key", keys=MARKER, expect="")
    model.act("click", x=MARKER, y=1, expect="")
    model.act("click", x=1, y=1, expect="", **{MARKER: 1})
    model.call(MARKER)
    model.call("type", picture=MARKER, text=MARKER, expect="")
    model.act(
        "report",
        outcome="gave_up",
        where_things_stand=MARKER,
        moments_that_cost_you=[MARKER],
    )
    assert model.hang_up() == 0
    assert MARKER in (model.run / "log.jsonl").read_text()

    record = published(model.run)
    written = json.dumps(record)
    assert MARKER not in written
    private = {"small", "frame", "aimed_at", "changes", "message", "code", "expect"}
    assert [line for line in record if private & set(line)] == []
    assert any(line["changes"] for line in lines(model.run, "changes"))
    calls = [line for line in record if line["event"] == "call"]
    first, second = (line["args"] for line in calls if line["tool"] == "type")
    assert first["length"] == len(MARKER)
    assert first["hash"] == second["hash"]
    keys = [line for line in calls if line["tool"] == "key"]
    assert [line["args"] for line in keys] == [{"length": 1}] * len(MARKER)
    typed = {line["n"] for line in calls if line["tool"] in ("type", "key")}
    seen = [line for line in record if line["event"] == "seen"]
    assert [line for line in seen if line["n"] in typed and "changed" in line] == []
    assert any("changed" in line for line in seen)
    (click,) = [line for line in calls if line["tool"] == "click"]
    assert click["args"] == {"x": 1, "y": 2, "hold": ["ctrl"]}
    assert calls[-1]["args"] == {"outcome": "gave_up"}
    assert [line["reason"] for line in record if line["event"] == "refused"] == [
        "unknown_key",
        "bad_value",
        "bad_value",
        "unknown_tool",
        "stale_picture",
    ]


def test_the_hash_of_a_text_differs_between_runs(start: Callable[[], Model]) -> None:
    hashes = set()
    for _ in range(2):
        model = start()
        model.call("look")
        model.act("type", text="the same text", expect="")
        model.hang_up()
        hashes |= {line["args"]["hash"] for line in published(model.run) if line.get("tool") == "type"}
    assert len(hashes) == 2


def test_only_the_owner_can_read_the_folder(model: Model) -> None:
    model.call("look")
    model.hang_up()
    found = [model.run, *model.run.rglob("*")]
    assert {path.name for path in found} >= {"log.jsonl", "hash.key", "frames", "0001.png"}
    assert [path for path in found if path.stat().st_mode & 0o077] == []


# -- starting it ------------------------------------------------------------------------


def run_command(*args: str | Path, **more: Any) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [COMMAND, *args], capture_output=True, text=True, timeout=60, check=False, **more
    )


def test_a_folder_in_a_git_checkout_is_refused(imitation: Imitation, tmp_path: Path) -> None:
    (tmp_path / "checkout" / ".git").mkdir(parents=True)
    run = tmp_path / "checkout" / "deep" / "run"
    done = run_command("serve", "--socket", imitation.path, "--run", run)
    assert done.returncode == 2
    assert "git checkout" in done.stderr
    assert not run.exists()


def test_a_folder_others_can_open_or_that_holds_a_run_is_refused(
    imitation: Imitation, model: Model, tmp_path: Path
) -> None:
    model.hang_up()
    done = run_command("serve", "--socket", imitation.path, "--run", model.run)
    assert (done.returncode, "already holds a run" in done.stderr) == (2, True)
    open_folder = tmp_path / "open"
    open_folder.mkdir()
    open_folder.chmod(0o755)
    done = run_command("serve", "--socket", imitation.path, "--run", open_folder)
    assert (done.returncode, "chmod 700" in done.stderr) == (2, True)
    assert list(open_folder.iterdir()) == []


def test_a_network_address_is_refused(tmp_path: Path) -> None:
    done = run_command("serve", "--socket", "127.0.0.1:5900", "--run", tmp_path / "run")
    assert done.returncode == 1
    assert "network address is not accepted" in done.stderr


def test_without_the_extra_the_client_works_and_the_command_says_what_to_install(
    tmp_path: Path,
) -> None:
    for name in ("numpy", "PIL"):
        (tmp_path / f"{name}.py").write_text(f"raise ModuleNotFoundError(name={name!r})")
    without = {**os.environ, "PYTHONPATH": str(tmp_path)}
    code = "import ui_bridge, ui_bridge.user, ui_bridge.user.keys"
    subprocess.run([sys.executable, "-c", code], env=without, check=True, timeout=60)
    done = run_command("serve", "--socket", "x", "--run", tmp_path / "run", env=without)
    assert done.returncode == 2
    assert 'pip install "ui-bridge-python[user]"' in done.stderr


# -- repeating a run --------------------------------------------------------------------


def test_replay_sends_the_same_inputs_again(
    imitation: Imitation, model: Model, tmp_path: Path
) -> None:
    model.call("look")
    model.act("click", x=40, y=50, expect="", hold=["ctrl"])
    model.act("type", text="Ab\n", expect=MARKER)
    model.act("key", keys="ctrl+shift+1", expect="")
    model.act("scroll", x=9, y=9, notches=-1)
    model.act("report", outcome="done", where_things_stand="", moments_that_cost_you=[])
    model.hang_up()
    keys, presses = imitation.keys, imitation.presses
    assert len(keys) == 2 + 4 + 2 + 2 + 6
    imitation.events.clear()
    out = tmp_path / "again"
    args = ("replay", "--socket", imitation.path, "--recorded", model.run)
    done = run_command(*args, "--run", out)
    assert done.returncode == 0, done.stderr
    imitation.wait(lambda: not imitation.connected)
    assert (imitation.keys, imitation.presses) == (keys, presses)
    assert (out / "end.png").exists()
    assert "Ab" not in done.stdout
    assert MARKER not in done.stdout

    imitation.events.clear()
    done = run_command(*args, "--run", tmp_path / "part", "--first", "4", "--last", "4")
    assert done.returncode == 0
    imitation.wait(lambda: not imitation.connected)
    assert imitation.presses == []
    assert imitation.keys_down == [0xFFE3, 0xFFE1, 0x21]


def test_replay_stops_at_another_screen(
    imitation: Imitation, model: Model, tmp_path: Path
) -> None:
    model.call("look")
    model.act("click", x=40, y=50, expect="")
    imitation.paint(0, 0, 320, 100, RED)
    model.call("wait", seconds=20, until_screen_changes=True, for_what="")
    model.act("click", x=41, y=51, expect="")
    model.hang_up()
    imitation.events.clear()
    done = run_command(
        "replay", "--socket", imitation.path, "--recorded", model.run,
        "--run", tmp_path / "again", "--patience", "0.5",
    )  # fmt: skip
    assert done.returncode == 3
    assert "Stopped before call 4" in done.stdout
    assert imitation.presses == [(1, 40, 50)]
    assert (tmp_path / "again" / "stopped-0004.png").exists()


def test_replay_does_not_click_on_something_new(
    imitation: Imitation, model: Model, tmp_path: Path
) -> None:
    model.call("look")
    model.act("click", x=40, y=50, expect="")
    model.act("click", x=160, y=100, expect="")
    model.hang_up()
    imitation.events.clear()
    imitation.on_event = lambda event: (
        imitation.paint(130, 80, 60, 40, RED) if event[:2] == ("pointer", 1) else None
    )
    args = ("replay", "--socket", imitation.path, "--recorded", model.run, "--patience", "0.5")
    done = run_command(*args, "--run", tmp_path / "again")
    assert done.returncode == 3
    assert "Stopped before call 3" in done.stdout
    assert "place it aims at" in done.stdout
    assert imitation.presses == [(1, 40, 50)]


def test_replay_stops_when_the_screen_differs_away_from_the_place(
    imitation: Imitation, model: Model, tmp_path: Path
) -> None:
    model.call("look")
    model.act("click", x=50, y=40, expect="")
    model.act("click", x=60, y=150, expect="")
    model.hang_up()
    imitation.events.clear()
    imitation.on_event = lambda event: (
        imitation.paint(160, 0, 160, 200, RED) if event[:2] == ("pointer", 1) else None
    )
    args = ("replay", "--socket", imitation.path, "--recorded", model.run, "--patience", "0.5")
    done = run_command(*args, "--run", tmp_path / "again")
    assert done.returncode == 3
    assert "of the screen is not as recorded" in done.stdout
    assert imitation.presses == [(1, 50, 40)]


def test_a_folder_without_pictures_cannot_be_repeated(
    imitation: Imitation, model: Model, tmp_path: Path
) -> None:
    model.call("look")
    model.act("click", x=40, y=50, expect="")
    model.hang_up()
    args = ("replay", "--socket", imitation.path, "--recorded")
    assert run_command(*args, model.run, "--run", tmp_path / "once").returncode == 0
    done = run_command(*args, tmp_path / "once", "--run", tmp_path / "twice")
    assert (done.returncode, "holds no pictures" in done.stderr) == (2, True)

"""The client, at the imitation."""

from __future__ import annotations

import struct
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from ui_bridge.user.screen import RemoteScreen, ScreenLostError

from .imitation import Imitation

CTRL, SHIFT = 0xFFE3, 0xFFE1
RED = (200, 10, 20)


@pytest.fixture
def screen(imitation: Imitation) -> Iterator[RemoteScreen]:
    with RemoteScreen(imitation.path, timeout=10) as connected:
        yield connected


def test_the_picture_has_the_colours_and_places_that_were_sent(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    began = time.monotonic()
    imitation.paint(30, 40, 50, 20, RED)
    assert screen.wait_for_change(began, most=5) is not None
    picture = screen.picture()
    assert picture.shape == (200, 320, 3)
    assert tuple(picture[40, 30]) == RED
    assert tuple(picture[59, 79]) == RED
    assert tuple(picture[39, 30]) == (90, 90, 90)
    assert tuple(picture[60, 80]) == (90, 90, 90)
    (change,) = screen.changes_since(began)
    assert change.box == (30, 40, 80, 60, 1000)


def test_sending_the_same_pixels_again_is_not_a_change(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    began = time.monotonic()
    imitation.paint(0, 0, 50, 50, (90, 90, 90))
    imitation.paint(5, 5, 3, 3, RED)
    imitation.copy(5, 5, 100, 100, 3, 3)
    imitation.copy(5, 5, 100, 100, 3, 3)
    imitation.paint(200, 100, 1, 1, RED)
    imitation.wait(lambda: len(screen.changes_since(began)) >= 3)
    assert [change.box[:2] for change in screen.changes_since(began)] == [
        (5, 5),
        (100, 100),
        (200, 100),
    ]


def test_a_click_arrives_where_it_was_aimed(imitation: Imitation, screen: RemoteScreen) -> None:
    screen.click(100, 50)
    screen.click(101, 51, button="right", double=True)
    imitation.wait(lambda: imitation.events[-1] == ("pointer", 0, 101, 51))
    imitation.wait(lambda: len(imitation.presses) == 3)
    assert imitation.presses == [(1, 100, 50), (4, 101, 51), (4, 101, 51)]


def test_keys_are_held_around_the_button(imitation: Imitation, screen: RemoteScreen) -> None:
    screen.click(10, 10, hold=["ctrl", "shift"])
    imitation.wait(lambda: len(imitation.keys) == 4)
    assert imitation.events[imitation.events.index(("key", CTRL, 1, 0)) :] == [
        ("key", CTRL, 1, 0),
        ("key", SHIFT, 1, 0),
        ("pointer", 1, 10, 10),
        ("pointer", 0, 10, 10),
        ("key", SHIFT, 0, 0),
        ("key", CTRL, 0, 0),
    ]


def test_a_drag_keeps_the_button_down_on_the_way(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    screen.drag(20, 30, 220, 130, hold=["shift"])
    imitation.wait(lambda: len(imitation.keys) == 2)
    down = [(x, y) for kind, buttons, x, y in imitation.events if kind == "pointer" and buttons]
    assert down[0] == (20, 30)
    assert down[-1] == (220, 130)
    assert len(set(down)) > 10
    assert ("pointer", 0, 220, 130) in imitation.events


def test_the_wheel_turns_down_for_positive_notches(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    screen.scroll(5, 5, 3)
    screen.scroll(5, 5, -2)
    imitation.wait(lambda: len(imitation.presses) == 5)
    assert [buttons for buttons, _, _ in imitation.presses] == [16, 16, 16, 8, 8]


def test_keys_go_up_in_the_opposite_order(imitation: Imitation, screen: RemoteScreen) -> None:
    screen.press("ctrl+shift+t")
    imitation.wait(lambda: len(imitation.keys) == 6)
    assert imitation.keys == [
        (CTRL, True),
        (SHIFT, True),
        (0x54, True),
        (0x54, False),
        (SHIFT, False),
        (CTRL, False),
    ]


@pytest.mark.parametrize("place", [(-1, 0), (0, -1), (320, 0), (0, 200)])
def test_a_place_outside_the_screen_sends_nothing(
    imitation: Imitation, screen: RemoteScreen, place: tuple[int, int]
) -> None:
    with pytest.raises(ValueError, match="320 x 200"):
        screen.click(*place)
    with pytest.raises(ValueError, match="320 x 200"):
        screen.drag(1, 1, *place)
    screen.press("a")
    imitation.wait(lambda: len(imitation.keys) == 2)
    assert imitation.presses == []


def test_an_input_that_fails_halfway_lets_go(
    imitation: Imitation, screen: RemoteScreen, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = time.sleep

    def sleep(seconds: float) -> None:
        if imitation.presses:
            raise KeyboardInterrupt
        real(seconds)

    with monkeypatch.context() as patch, pytest.raises(KeyboardInterrupt):
        patch.setattr("ui_bridge.user.screen.time.sleep", sleep)
        # Slow the way down, so that the press arrives before the next pause.
        real_point = screen._point

        def point(x: int, y: int, buttons: int) -> None:
            real_point(x, y, buttons)
            real(0.02)

        patch.setattr(screen, "_point", point)
        screen.drag(10, 10, 100, 100, hold=["ctrl"])
    imitation.wait(lambda: (CTRL, False) in imitation.keys)
    pointers = [event for event in imitation.events if event[0] == "pointer"]
    assert pointers[-2][1] == 1
    assert pointers[-1][1] == 0


def test_the_pointer_is_drawn_only_when_asked(imitation: Imitation) -> None:
    # 3 x 2 pixels, the middle column see-through, its hot point at (1, 0)
    imitation.pointer_shape = (
        struct.pack(">HHHHi", 1, 0, 3, 2, -239)
        + bytes((1, 2, 250, 0)) * 6
        + bytes((0b10100000, 0b10100000))
    )
    imitation.pointer_at = (60, 70)
    with RemoteScreen(imitation.path) as screen:
        assert screen.pointer == (60, 70)
        with_it, without = screen.picture(pointer=True), screen.picture()
        assert (without == 90).all()
        drawn = {(int(x), int(y)) for y, x in zip(*(with_it != 90).any(axis=2).nonzero(), strict=True)}
        assert drawn == {(59, 70), (61, 70), (59, 71), (61, 71)}
        assert tuple(with_it[70, 59]) == (250, 2, 1)
        screen.move(0, 199)  # half of it outside
        assert (screen.picture(pointer=True) != 90).any(axis=2).sum() == 1


def test_before_the_screen_says_where_it_is_no_pointer_is_drawn(screen: RemoteScreen) -> None:
    assert screen.pointer is None
    assert (screen.picture(pointer=True) == 90).all()
    screen.move(100, 100)
    assert (screen.picture(pointer=True) != 90).any()


def test_a_screen_that_changes_its_size(imitation: Imitation, screen: RemoteScreen) -> None:
    screen.click(300, 10)
    imitation.resize(200, 260)
    imitation.wait(lambda: screen.height == 260)
    assert screen.picture().shape == (260, 200, 3)
    with pytest.raises(ValueError, match="200 x 260"):
        screen.click(300, 10)
    screen.click(10, 250)
    imitation.wait(lambda: len(imitation.presses) == 2)


def test_a_broken_connection_is_not_a_quiet_screen(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    imitation.hang_up()
    with pytest.raises(ScreenLostError):
        screen.wait_for_change(time.monotonic(), most=10)
    for call in (screen.picture, lambda: screen.click(1, 1), lambda: screen.press("a")):
        with pytest.raises(ScreenLostError):
            call()


@pytest.mark.parametrize(
    "data",
    [
        b"\x63",
        struct.pack(">BxHHHHHi", 0, 1, 300, 0, 21, 1, 0),
        struct.pack(">BxHHHHHiHH", 0, 1, 0, 0, 10, 10, 1, 315, 0),
        struct.pack(">BxHHHHHi", 0, 1, 0, 0, 1, 1, 7),
    ],
    ids=["unknown message", "outside", "copied from outside", "unknown encoding"],
)
def test_nonsense_from_the_screen_ends_the_connection(
    imitation: Imitation, screen: RemoteScreen, data: bytes
) -> None:
    imitation.send(data)
    with pytest.raises(ScreenLostError):
        screen.wait_for_change(time.monotonic(), most=10)


GREY = (90, 90, 90)


def test_a_blinking_caret_is_not_a_change(imitation: Imitation, screen: RemoteScreen) -> None:
    for count, colour in enumerate((RED, GREY, RED), 1):
        imitation.paint(10, 10, 5, 20, colour)
        imitation.wait(lambda count=count: len(screen.changes_since(0)) == count)  # type: ignore[misc]
    shown = time.monotonic()
    imitation.paint(10, 10, 5, 20, GREY)
    assert screen.wait_for_change(shown, most=0.5) is None
    imitation.paint(10, 10, 60, 20, RED)  # a line of text where the caret was
    change = screen.wait_for_change(shown, most=5)
    assert change is not None
    assert change.box[:4] == (10, 10, 70, 30)


def test_what_appears_on_a_page_that_was_just_drawn_is_a_change(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    for count, colour in enumerate((RED, GREY), 1):
        imitation.paint(0, 0, 320, 200, colour)
        imitation.wait(lambda count=count: len(screen.changes_since(0)) == count)  # type: ignore[misc]
    shown = time.monotonic()
    imitation.paint(100, 100, 20, 20, RED)
    assert screen.wait_for_change(shown, most=10) is not None


def test_a_place_that_changed_once_is_not_moving_by_itself(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    imitation.paint(10, 10, 20, 20, RED)
    imitation.wait(lambda: bool(screen.changes_since(0)))
    shown = time.monotonic()
    imitation.paint(10, 10, 20, 20, GREY)
    assert screen.wait_for_change(shown, most=10) is not None


def test_an_update_that_arrives_slowly_is_a_change_after_the_picture(
    imitation: Imitation, screen: RemoteScreen
) -> None:
    update = struct.pack(">BxHHHHHi", 0, 1, 0, 0, 320, 100, 0) + bytes((0, 0, 200, 0)) * 32_000
    imitation.send(update[:5000])
    time.sleep(0.3)
    shown = time.monotonic()
    assert (screen.picture() == 90).all()
    imitation.send(update[5000:])
    assert screen.wait_for_change(shown, most=10) is not None


def test_a_screen_that_first_sends_no_pixels_is_waited_for(imitation: Imitation) -> None:
    half = bytes((90, 90, 90, 0)) * (320 * 100)
    imitation.first_updates = [
        struct.pack(">BxH", 0, 0),
        struct.pack(">BxHHHHHi", 0, 1, 0, 0, 320, 100, 0) + half,
    ]
    with RemoteScreen(imitation.path) as screen:
        assert (screen.picture() == 90).all()


def test_a_screen_with_a_password_is_refused(imitation: Imitation) -> None:
    imitation.security = b"\x01\x02"
    with pytest.raises(ScreenLostError, match="password"):
        RemoteScreen(imitation.path, timeout=5)


def test_something_else_behind_the_socket_is_refused(imitation: Imitation) -> None:
    imitation.version = b"HTTP/1.1 400"
    with pytest.raises(ScreenLostError, match=r"RFB 3\.8"):
        RemoteScreen(imitation.path, timeout=5)


@pytest.mark.parametrize("address", ["localhost:5900", "127.0.0.1:0", "/dev/null"])
def test_only_a_socket_file_is_accepted(address: str) -> None:
    with pytest.raises(ScreenLostError, match="not a socket file"):
        RemoteScreen(address)


def test_a_path_longer_than_a_socket_address(tmp_path: Path) -> None:
    folder = tmp_path / ("long" * 30)
    folder.mkdir()
    imitation = Imitation(folder / "screen.sock")
    with RemoteScreen(imitation.path) as screen:
        assert screen.width == 320
    imitation.close()

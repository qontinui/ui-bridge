"""What the keyboard sends. The expected codes are written out by hand, not taken from the code."""

from __future__ import annotations

import pytest

from ui_bridge.user.keys import UnknownKeyError, chord, held_keys, strokes

CTRL, SHIFT, ALT, SUPER = 0xFFE3, 0xFFE1, 0xFFE9, 0xFFEB

COMBINATIONS = [
    ("enter", [0xFF0D]),
    ("Return", [0xFF0D]),
    ("Escape", [0xFF1B]),
    ("esc", [0xFF1B]),
    ("tab", [0xFF09]),
    ("insert", [0xFF63]),
    ("delete", [0xFFFF]),
    ("backspace", [0xFF08]),
    ("PageDown", [0xFF56]),
    ("space", [0x20]),
    (" ", [0x20]),
    ("F1", [0xFFBE]),
    ("f5", [0xFFC2]),
    ("F12", [0xFFC9]),
    ("super", [SUPER]),
    ("a", [0x61]),
    ("T", [SHIFT, 0x54]),
    ("?", [SHIFT, 0x3F]),
    ("+", [SHIFT, 0x2B]),
    ("plus", [SHIFT, 0x2B]),
    ("-", [0x2D]),
    ("ctrl+a", [CTRL, 0x61]),
    ("control+a", [CTRL, 0x61]),
    ("Ctrl + A", [CTRL, 0x61]),
    ("ctrl+C", [CTRL, 0x63]),
    ("ctrl+shift+c", [CTRL, SHIFT, 0x43]),
    ("ctrl+shift+t", [CTRL, SHIFT, 0x54]),
    ("ctrl+shift+T", [CTRL, SHIFT, 0x54]),
    ("ctrl+shift+1", [CTRL, SHIFT, 0x21]),
    ("ctrl+shift+/", [CTRL, SHIFT, 0x3F]),
    ("ctrl+?", [CTRL, SHIFT, 0x3F]),
    ("ctrl++", [CTRL, SHIFT, 0x2B]),
    ("ctrl+plus", [CTRL, SHIFT, 0x2B]),
    ("ctrl+shift++", [CTRL, SHIFT, 0x2B]),
    ("ctrl+=", [CTRL, 0x3D]),
    ("shift+tab", [SHIFT, 0xFE20]),
    ("ctrl+shift+tab", [CTRL, SHIFT, 0xFE20]),
    ("ctrl+tab", [CTRL, 0xFF09]),
    ("alt+f4", [ALT, 0xFFC1]),
    ("ctrl+alt+delete", [CTRL, ALT, 0xFFFF]),
]

TEXTS = [
    ("aB", [[0x61], [SHIFT, 0x42]]),
    ("1!", [[0x31], [SHIFT, 0x21]]),
    ("a b", [[0x61], [0x20], [0x62]]),
    ("\t", [[0xFF09]]),
    ("\n", [[0xFF0D]]),
    ("x\r\ny", [[0x78], [0xFF0D], [0x79]]),
    ("é", [[0xE9]]),
    ("É", [[0xC9]]),
    ("–", [[0x01002013]]),
    ("€", [[0x010020AC]]),
    ("Ж", [[0x01000416]]),
]


@pytest.mark.parametrize(("keys", "codes"), COMBINATIONS)
def test_combination(keys: str, codes: list[int]) -> None:
    assert chord(keys) == codes


@pytest.mark.parametrize(("text", "codes"), TEXTS)
def test_text(text: str, codes: list[list[int]]) -> None:
    assert strokes(text) == codes


def test_every_sign_of_a_us_keyboard_that_needs_shift_gets_it() -> None:
    small = "`1234567890-=[]\\;',./abcdefghijklmnopqrstuvwxyz"
    large = '~!@#$%^&*()_+{}|:"<>?ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    assert strokes(small) == [[ord(sign)] for sign in small]
    assert strokes(large) == [[SHIFT, ord(sign)] for sign in large]
    for one, other in zip(small, large, strict=True):
        assert chord(f"ctrl+shift+{one}") == [CTRL, SHIFT, ord(other)]


@pytest.mark.parametrize("keys", ["entre", "ctrl+foo", "f13", "a+b", "a+ctrl", "ctrl+", "", "\x07"])
def test_an_unknown_combination_is_refused(keys: str) -> None:
    with pytest.raises(UnknownKeyError):
        chord(keys)


def test_the_refusal_names_the_keys_there_are() -> None:
    with pytest.raises(UnknownKeyError, match="enter.*pagedown.*f12"):
        chord("entre")


@pytest.mark.parametrize("text", ["a\x07", "\x1b[A", "\ud800"])
def test_a_text_no_keyboard_types_is_refused(text: str) -> None:
    with pytest.raises(UnknownKeyError):
        strokes(text)


def test_only_modifiers_can_be_held() -> None:
    assert held_keys(["ctrl", "shift", "control"]) == [CTRL, SHIFT]
    with pytest.raises(UnknownKeyError):
        held_keys(["a"])

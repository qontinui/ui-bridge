"""
What a keyboard sends.

The screen server matches the keys held against the sign it is asked for. Send a
small ``t`` while Shift is down and it lets go of Shift first, so the program gets
Ctrl+T instead of Ctrl+Shift+T. The functions here therefore always name the sign
that the keys held would really produce on a US keyboard.
"""

from __future__ import annotations

from collections.abc import Iterable

CTRL = 0xFFE3
SHIFT = 0xFFE1
ALT = 0xFFE9
SUPER = 0xFFEB
ENTER = 0xFF0D
TAB = 0xFF09
ISO_LEFT_TAB = 0xFE20

MODIFIERS: dict[str, int] = {
    "ctrl": CTRL,
    "control": CTRL,
    "shift": SHIFT,
    "alt": ALT,
    "option": ALT,
    "super": SUPER,
    "win": SUPER,
}

NAMED_KEYS: dict[str, int] = {
    "enter": ENTER,
    "return": ENTER,
    "tab": TAB,
    "esc": 0xFF1B,
    "escape": 0xFF1B,
    "backspace": 0xFF08,
    "delete": 0xFFFF,
    "del": 0xFFFF,
    "insert": 0xFF63,
    "ins": 0xFF63,
    "up": 0xFF52,
    "down": 0xFF54,
    "left": 0xFF51,
    "right": 0xFF53,
    "home": 0xFF50,
    "end": 0xFF57,
    "pageup": 0xFF55,
    "pagedown": 0xFF56,
    "space": 0x20,
    "plus": 0x2B,
    "menu": 0xFF67,
    **{f"f{n}": 0xFFBE + n - 1 for n in range(1, 13)},
}

_WITH_SHIFT = dict(
    zip("1234567890-=[]\\;',./`", '!@#$%^&*()_+{}|:"<>?~', strict=True)
)
_NEEDS_SHIFT = frozenset(_WITH_SHIFT.values())


class UnknownKeyError(ValueError):
    """A key or a sign that this keyboard does not have. Nothing was sent."""


def _keysym(sign: str) -> int:
    code = ord(sign)
    if 0x20 <= code <= 0x7E or 0xA0 <= code <= 0xFF:
        return code
    if code < 0x20 or 0x7F <= code <= 0x9F or 0xD800 <= code <= 0xDFFF:
        raise UnknownKeyError(f"No key types the character U+{code:04X}.")
    return 0x01000000 + code


def _sign_needs_shift(sign: str) -> bool:
    # Only for what a US keyboard has. The screen server finds a key for any other sign itself.
    return sign in _NEEDS_SHIFT or (sign.isascii() and sign.isupper())


def _unknown(name: str) -> UnknownKeyError:
    known = ", ".join([*MODIFIERS, *NAMED_KEYS])
    return UnknownKeyError(
        f"There is no key {name!r}. Use one character, or one of: {known}."
    )


def _split(keys: str) -> list[str]:
    if len(keys) == 1:
        return [keys]
    text = keys.strip()
    plus = text == "+" or text.endswith("++")
    parts = [] if text == "+" else (text[:-2] if plus else text).split("+")
    return [part.strip() for part in parts] + (["+"] if plus else [])


def chord(keys: str) -> list[int]:
    """
    The key codes for one key or a combination, in the order they go down.

    ``"enter"``, ``"ctrl+a"``, ``"ctrl+shift+t"``, ``"ctrl++"``. In a combination a
    letter is the key, not the capital: ``"ctrl+C"`` is Ctrl+C, and Shift is held only
    when it is named or when the sign cannot be typed without it (``"ctrl+?"``).
    """
    held: list[int] = []
    last: str | None = None
    parts = _split(keys)
    for part in parts:
        modifier = MODIFIERS.get(part.lower())
        if modifier is not None:
            if last is not None:
                raise UnknownKeyError("Name the keys to hold first, then the one key to press.")
            if modifier not in held:
                held.append(modifier)
        elif last is not None:
            raise UnknownKeyError("Only one key can be pressed while others are held.")
        elif len(part) == 1 or part.lower() in NAMED_KEYS:
            last = part
        else:
            raise _unknown(part)
    if last is None:
        return held
    if len(last) > 1:
        code = NAMED_KEYS[last.lower()]
        if code == TAB and SHIFT in held:
            code = ISO_LEFT_TAB
        elif code == 0x2B and SHIFT not in held:
            held.append(SHIFT)
        return [*held, code]
    if SHIFT in held:
        last = _WITH_SHIFT.get(last, last.upper() if last.isascii() else last)
    elif len(parts) > 1 and last.isascii():
        last = last.lower()
    if _sign_needs_shift(last) and SHIFT not in held:
        held.append(SHIFT)
    return [*held, _keysym(last)]


def strokes(text: str) -> list[list[int]]:
    """The key codes for typing ``text``, one list per character. A newline is Enter."""
    result: list[list[int]] = []
    for sign in text.replace("\r\n", "\n").replace("\r", "\n"):
        if sign == "\n":
            result.append([ENTER])
        elif sign == "\t":
            result.append([TAB])
        elif _sign_needs_shift(sign):
            result.append([SHIFT, _keysym(sign)])
        else:
            result.append([_keysym(sign)])
    return result


def held_keys(names: Iterable[str]) -> list[int]:
    """The key codes of keys to hold during a click, a drag or a turn of the wheel."""
    codes: list[int] = []
    for name in names:
        code = MODIFIERS.get(name.lower())
        if code is None:
            raise UnknownKeyError(f"{name!r} cannot be held. Use: {', '.join(MODIFIERS)}.")
        if code not in codes:
            codes.append(code)
    return codes

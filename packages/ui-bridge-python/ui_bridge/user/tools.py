"""The nine tools a model gets, and the check of what it sends. None names an element."""

from __future__ import annotations

from typing import Any

from .screen import RemoteScreen

INPUTS = frozenset({"click", "move", "drag", "scroll", "type", "key", "report"})
"""The tools that need the code of the newest picture."""

LONGEST_WAIT = 300

_FREE_TEXT = {"type": "string", "maxLength": 4000}
_EXPECT = {
    "expect": {**_FREE_TEXT, "description": "In a few words: what you expect to happen."}
}
_PICTURE = {
    "picture": {
        "type": "string",
        "maxLength": 20,
        "description": "The code beside the newest picture you were given.",
    }
}
_HOLD = {
    "hold": {
        "type": "array",
        "items": {"type": "string", "enum": ["ctrl", "shift", "alt"]},
        "maxItems": 3,
        "description": "Keys to hold meanwhile.",
    }
}


class BadValueError(ValueError):
    """The model sent a value that the tool does not take. Nothing was sent to the screen."""


def _tool(
    name: str, description: str, properties: dict[str, Any], optional: tuple[str, ...] = ()
) -> dict[str, Any]:
    if name in INPUTS:
        properties = {**_PICTURE, **properties}
    return {
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": [key for key in properties if key not in optional],
            "additionalProperties": False,
        },
    }


def tools(width: int, height: int) -> list[dict[str, Any]]:
    """The tools for a screen of this size, as MCP lists them."""
    x = {"type": "integer", "minimum": 0, "maximum": width - 1}
    y = {"type": "integer", "minimum": 0, "maximum": height - 1}
    return [
        _tool("look", "Look at the screen.", {}),
        _tool(
            "click",
            "Move the mouse to a point and click. Returns the screen afterwards.",
            {
                "x": x,
                "y": y,
                "button": {"type": "string", "enum": ["left", "right", "middle"]},
                "double": {"type": "boolean"},
                **_HOLD,
                **_EXPECT,
            },
            optional=("button", "double", "hold"),
        ),
        _tool(
            "move",
            "Move the mouse to a point without clicking (hover). Returns the screen afterwards.",
            {"x": x, "y": y},
        ),
        _tool(
            "drag",
            "Press the left button at one point, move to another, let go.",
            {"x0": x, "y0": y, "x1": x, "y1": y, **_HOLD, **_EXPECT},
            optional=("hold",),
        ),
        _tool(
            "scroll",
            "Turn the mouse wheel at a point. Positive is down.",
            {
                "x": x,
                "y": y,
                "notches": {"type": "integer", "minimum": -15, "maximum": 15},
                **_HOLD,
            },
            optional=("hold",),
        ),
        _tool(
            "type",
            "Type text on the keyboard. A newline presses Enter and a tab presses Tab. All of it is "
            "typed before you see the next picture.",
            {"text": {"type": "string", "maxLength": 2000}, **_EXPECT},
        ),
        _tool(
            "key",
            'Press one key or a combination, for example "enter", "f5", "ctrl+a", "ctrl+shift+t".',
            {"keys": {"type": "string", "maxLength": 60}, **_EXPECT},
        ),
        _tool(
            "wait",
            "Wait and keep watching the screen: some seconds, or until the screen changes. "
            "At most 5 minutes.",
            {
                "seconds": {"type": "number", "minimum": 0.5, "maximum": LONGEST_WAIT},
                "until_screen_changes": {
                    "type": "boolean",
                    "description": "Stop waiting at the first change since the newest picture.",
                },
                "for_what": _FREE_TEXT,
            },
            optional=("seconds", "until_screen_changes"),
        ),
        _tool(
            "report",
            "End the task. Call this once, when you are done or when you would give up.",
            {
                "outcome": {
                    "type": "string",
                    "enum": ["done", "gave_up", "needs_something_outside_the_computer"],
                },
                "where_things_stand": {
                    **_FREE_TEXT,
                    "description": "What is true now, in your own words. "
                    "Say what you are not sure of.",
                },
                "moments_that_cost_you": {
                    "type": "array",
                    "items": _FREE_TEXT,
                    "maxItems": 50,
                    "description": "Moments that confused you, slowed you down or surprised you. "
                    "Say where on the screen and what you expected.",
                },
            },
        ),
    ]


def _check(name: str, rule: dict[str, Any], value: Any) -> Any:
    kind = rule["type"]
    if kind == "integer" and isinstance(value, float) and value.is_integer():
        value = int(value)
    python: dict[str, Any] = {"string": str, "boolean": bool, "integer": int, "number": (int, float), "array": list}
    if not isinstance(value, python[kind]) or (isinstance(value, bool) and kind != "boolean"):
        raise BadValueError(f"{name} must be of the type {kind}.")
    if "enum" in rule and value not in rule["enum"]:
        raise BadValueError(f"{name} must be one of: {', '.join(rule['enum'])}.")
    if kind in ("integer", "number") and not rule["minimum"] <= value <= rule["maximum"]:
        raise BadValueError(f"{name} must be from {rule['minimum']} to {rule['maximum']}.")
    if "maxLength" in rule and len(value) > rule["maxLength"]:
        raise BadValueError(f"{name} may have at most {rule['maxLength']} characters.")
    if kind == "array":
        if len(value) > rule["maxItems"]:
            raise BadValueError(f"{name} may have at most {rule['maxItems']} entries.")
        value = [_check(f"each entry of {name}", rule["items"], item) for item in value]
    return value


def checked(tool: dict[str, Any], args: dict[str, Any]) -> dict[str, Any]:
    """The arguments, checked against the tool's own schema. Raises :class:`BadValueError`."""
    schema = tool["inputSchema"]
    for name in schema["required"]:
        if name not in args:
            raise BadValueError(f"{name} is missing.")
    for name in args:
        if name not in schema["properties"]:
            raise BadValueError(f"{tool['name']} takes no {name[:40]!r}.")
    values = {k: _check(k, schema["properties"][k], v) for k, v in args.items()}
    if tool["name"] == "wait" and "seconds" not in values:
        if not values.get("until_screen_changes"):
            raise BadValueError("Give seconds, or until_screen_changes, or both.")
        values["seconds"] = LONGEST_WAIT
    return values


def target(args: dict[str, Any]) -> tuple[int, int] | None:
    """The place an input aims at, if it aims at one: for a drag, where it begins."""
    if "x0" in args:
        return args["x0"], args["y0"]
    return (args["x"], args["y"]) if "x" in args else None


def perform(screen: RemoteScreen, tool: str, args: dict[str, Any]) -> float:
    """Do one input with the real mouse and keyboard. Returns the time it began to act."""
    hold = args.get("hold", ())
    if tool == "click":
        return screen.click(
            args["x"],
            args["y"],
            button=args.get("button", "left"),
            double=args.get("double", False),
            hold=hold,
        )
    if tool == "move":
        return screen.move(args["x"], args["y"])
    if tool == "drag":
        return screen.drag(args["x0"], args["y0"], args["x1"], args["y1"], hold=hold)
    if tool == "scroll":
        return screen.scroll(args["x"], args["y"], args["notches"], hold=hold)
    if tool == "type":
        return screen.type(args["text"])
    if tool == "key":
        return screen.press(args["keys"])
    raise ValueError(f"{tool} is not an input")

"""The command ``ui-bridge-user``."""

from __future__ import annotations

import argparse
import signal
import sys
from collections.abc import Sequence
from types import FrameType

_MISSING = (
    "ui-bridge-user needs numpy and pillow. Install them with: "
    'pip install "ui-bridge-python[user]"'
)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="ui-bridge-user",
        description="A real mouse and keyboard at a remote screen, for a model that only sees it.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="offer the screen to a model, over MCP on stdio")
    replay = commands.add_parser("replay", help="repeat a recorded run without a model")
    for command in (serve, replay):
        command.add_argument(
            "--socket", required=True, metavar="FILE", help="the socket file of the screen (RFB)"
        )
        command.add_argument(
            "--run",
            required=True,
            metavar="FOLDER",
            help="a new folder for everything this run writes; only you can read it",
        )
    replay.add_argument(
        "--recorded", required=True, metavar="FOLDER", help="the folder of the run to repeat"
    )
    replay.add_argument("--first", type=int, default=1, metavar="N", help="the first call to repeat")
    replay.add_argument("--last", type=int, metavar="N", help="the last call to repeat")
    replay.add_argument(
        "--patience",
        type=float,
        default=90.0,
        metavar="SECONDS",
        help="how long to wait for a screen to look as recorded (default: %(default)g)",
    )
    return parser


def _stop(number: int, _: FrameType | None) -> None:
    # As an exception, so that keys are let go and the last lines are written.
    raise SystemExit(128 + number)


def main(argv: Sequence[str] | None = None) -> int:
    """0: done. 1: no screen, or it broke. 2: wrong use. 3: a replay met another screen."""
    options = _parser().parse_args(argv)
    try:
        from .record import Run, RunFolderError
        from .replay import replay
        from .screen import RemoteScreen, ScreenLostError
        from .server import serve
    except ModuleNotFoundError as error:
        if error.name not in ("numpy", "PIL"):
            raise
        print(_MISSING, file=sys.stderr)
        return 2
    signal.signal(signal.SIGTERM, _stop)
    try:
        with RemoteScreen(options.socket) as screen:
            run = Run(options.run)
            if options.command == "serve":
                if serve(screen, run, sys.stdin.buffer, sys.stdout.buffer):
                    return 0
                print("The connection to the screen broke.", file=sys.stderr)
                return 1
            same = replay(
                screen,
                options.recorded,
                run,
                first=options.first,
                last=options.last,
                patience=options.patience,
            )
            return 0 if same else 3
    except RunFolderError as error:
        print(error, file=sys.stderr)
        return 2
    except ScreenLostError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

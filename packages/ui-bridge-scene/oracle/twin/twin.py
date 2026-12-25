"""Line server: one JSON request per stdin line, one JSON response per stdout line."""

import json
import sys

from contract import Scene


def respond(request):
    """The response to one request."""
    world = request["world"]
    scene = Scene(world, request.get("margins"))
    only = request.get("only", world.get("only"))
    wanted = list(scene.entities) if only is None else only
    missing = [i for i in wanted if i not in scene.entities]
    if missing:
        raise ValueError(f"unknown entity ids in only: {missing}")
    return {
        "entities": {i: scene.answer(i) for i in wanted},
        "picks": [scene.pick(x, y) for x, y in request.get("picks") or ()],
    }


def handle(line):
    """The response text to one raw line; a failure becomes an error response."""
    try:
        return json.dumps(respond(json.loads(line.decode("utf-8"))), allow_nan=False)
    # The server must outlive any malformed request, whatever it trips over.
    except Exception as error:
        return json.dumps({"error": f"{type(error).__name__}: {error}"})


def main():
    # Binary streams: UTF-8 and bare "\n" line ends on every platform.
    for line in sys.stdin.buffer:
        sys.stdout.buffer.write(handle(line).encode("utf-8") + b"\n")
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()

import asyncio
from http import HTTPStatus
import json
import os
import secrets
import signal
import websockets

try:
    from websockets.datastructures import Headers
    from websockets.http11 import Response
    HAS_NEW_WS = True
except ImportError:
    HAS_NEW_WS = False

ROOMS = {}


def generate_code():
    for _ in range(100):
        code = str(secrets.randbelow(900000) + 100000)
        if code not in ROOMS:
            return code
    raise RuntimeError("No available room codes")


def health_check(*args):
    if HAS_NEW_WS and len(args) == 2 and hasattr(args[1], "headers"):
        request = args[1]
        if request.headers.get("Upgrade", "").lower() == "websocket":
            return None
        headers = Headers([("Content-Type", "text/plain"), ("Access-Control-Allow-Origin", "*")])
        return Response(200, "OK", headers, b"QuickDrop Signaling OK\n")
    if len(args) == 2:
        headers = args[1]
        if headers.get("Upgrade", "").lower() == "websocket":
            return None
        return (HTTPStatus.OK, [("Content-Type", "text/plain")], b"QuickDrop Signaling OK\n")
    return None


async def safe_send(ws, payload):
    if ws is None:
        return
    try:
        await ws.send(json.dumps(payload))
    except Exception:
        pass


async def cleanup_client(ws, state):
    code = state.get("room")
    role = state.get("role")
    if not code or code not in ROOMS:
        state["room"] = None
        state["role"] = None
        return
    room = ROOMS[code]
    if role == "host" and room.get("host") is ws:
        peer = room.get("peer")
        ROOMS.pop(code, None)
        await safe_send(peer, {"type": "peer-left", "reason": "host-disconnected"})
    elif role == "peer" and room.get("peer") is ws:
        room["peer"] = None
        await safe_send(room.get("host"), {"type": "peer-left", "reason": "peer-disconnected"})
    state["room"] = None
    state["role"] = None


async def handle_client(ws):
    state = {"room": None, "role": None}
    try:
        async for raw in ws:
            if not isinstance(raw, str):
                continue
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await safe_send(ws, {"type": "error", "message": "Geçersiz JSON"})
                continue

            msg_type = msg.get("type")

            if msg_type == "create":
                await cleanup_client(ws, state)
                requested = str(msg.get("room", "")).strip()
                if len(requested) == 6 and requested.isdigit() and requested not in ROOMS:
                    code = requested
                else:
                    code = generate_code()
                ROOMS[code] = {"host": ws, "peer": None}
                state["room"] = code
                state["role"] = "host"
                await safe_send(ws, {"type": "created", "room": code})

            elif msg_type == "join":
                await cleanup_client(ws, state)
                code = str(msg.get("room", "")).strip()
                room = ROOMS.get(code)
                if not room:
                    await safe_send(ws, {"type": "error", "message": "Oda bulunamadı"})
                    continue
                if room.get("peer") is not None:
                    await safe_send(ws, {"type": "error", "message": "Oda şu an dolu"})
                    continue
                room["peer"] = ws
                state["room"] = code
                state["role"] = "peer"
                await safe_send(ws, {"type": "joined", "room": code})
                await safe_send(room.get("host"), {"type": "peer-joined", "room": code})

            elif msg_type in ("offer", "answer", "ice"):
                code = state.get("room")
                role = state.get("role")
                room = ROOMS.get(code) if code else None
                if not room:
                    continue
                target = room.get("peer") if role == "host" else room.get("host")
                await safe_send(target, msg)

            elif msg_type == "leave":
                await cleanup_client(ws, state)
    except Exception:
        pass
    finally:
        await cleanup_client(ws, state)


async def main():
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8765"))
    stop = asyncio.get_running_loop().create_future()

    def handle_signal():
        if not stop.done():
            stop.set_result(None)

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, handle_signal)
        except NotImplementedError:
            pass

    async with websockets.serve(
        handle_client,
        host,
        port,
        process_request=health_check,
        ping_interval=20,
        ping_timeout=20,
        max_size=1048576,
    ):
        print(f"QuickDrop signaling listening on ws://{host}:{port}", flush=True)
        await stop


if __name__ == "__main__":
    asyncio.run(main())

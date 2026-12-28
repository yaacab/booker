"""Private, bounded pre-parse guard for the disabled-by-default local preview."""

import json

import anyio
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from booker_api.config import event_build_preview_allowed

PREVIEW_PATH = "/event-build/preview"
MAX_PREVIEW_BYTES = 8192
PRIVATE_HEADERS = {"Cache-Control": "private, no-store", "Vary": "Authorization, X-Booker-Org"}


class EventBuildPreviewMiddleware:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("path", "").rstrip("/") != PREVIEW_PATH:
            await self.app(scope, receive, send)
            return

        async def private_send(message):
            if message["type"] == "http.response.start":
                vary = [value.decode("latin1") for name, value in message.get("headers", ())
                        if name.lower() == b"vary"]
                headers = [(name, value) for name, value in message.get("headers", ())
                           if name.lower() not in {b"cache-control", b"vary"}]
                names = {part.strip().lower(): part.strip()
                         for value in vary for part in value.split(",") if part.strip()}
                names.update({"authorization": "Authorization", "x-booker-org": "X-Booker-Org"})
                headers.extend(((b"cache-control", b"private, no-store"),
                                (b"vary", ", ".join(names.values()).encode("latin1"))))
                message = {**message, "headers": headers}
            await send(message)

        async def reject(status_code, detail):
            response = JSONResponse({"detail": detail}, status_code=status_code)
            await response(scope, receive, private_send)

        if not event_build_preview_allowed() or scope.get("path") != PREVIEW_PATH:
            await reject(404, "Предпросмотр недоступен")
            return
        if scope.get("method") != "POST":
            await self.app(scope, receive, private_send)
            return
        if scope.get("query_string"):
            await reject(400, "Параметры запроса не поддерживаются")
            return

        seen = set()
        for name, value in scope.get("headers", ()):
            key = name.lower()
            if key not in {b"content-length", b"authorization", b"x-booker-org", b"content-type"}:
                continue
            if key in seen or len(value) > 512:
                await reject(400, "Некорректные заголовки запроса")
                return
            seen.add(key)
            if key == b"content-length":
                if not value.isdigit() or len(value) > 9:
                    await reject(400, "Некорректный размер запроса")
                    return
                if int(value) > MAX_PREVIEW_BYTES:
                    await reject(413, "Запрос слишком большой")
                    return
            if key == b"content-type" and value.lower().split(b";", 1)[0].strip() != b"application/json":
                await reject(415, "Ожидается JSON")
                return

        chunks = bytearray()
        try:
            with anyio.fail_after(2):
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    if message["type"] != "http.request":
                        continue
                    chunk = message.get("body", b"")
                    if len(chunks) + len(chunk) > MAX_PREVIEW_BYTES:
                        await reject(413, "Запрос слишком большой")
                        return
                    chunks.extend(chunk)
                    if not message.get("more_body", False):
                        break
        except TimeoutError:
            await reject(408, "Превышено время получения запроса")
            return
        def checked_object(pairs):
            obj = {}
            for key, value in pairs:
                if key in obj:
                    raise ValueError("Duplicate JSON key")
                obj[key] = value
            return obj

        try:
            # Small bounded JSON parse checks duplicate keys and deep malformed
            # input before the framework's ordinary strict model validation.
            parsed = json.loads(chunks.decode("utf-8"), object_pairs_hook=checked_object)
            if not isinstance(parsed, dict):
                raise TypeError("Expected object")
        except (ValueError, TypeError, UnicodeError, RecursionError):
            await reject(422, "Некорректный JSON")
            return
        delivered = False

        async def replay():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": bytes(chunks), "more_body": False}
            return await receive()

        await self.app(scope, replay, private_send)

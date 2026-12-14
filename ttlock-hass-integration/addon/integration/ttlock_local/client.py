"""WebSocket client for the TTLock add-on's /ha endpoint."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
import itertools
import logging
from typing import Any

import aiohttp

_LOGGER = logging.getLogger(__name__)

COMMAND_TIMEOUT = 90  # commands queue behind other work on the same lock
RECONNECT_MAX = 30


class CannotConnect(Exception):
    """The add-on could not be reached."""


class InvalidAuth(Exception):
    """The add-on refused the token."""


class CommandFailed(Exception):
    """The add-on could not carry out a command."""


class TTLockClient:
    """Keeps a connection to the add-on and the latest state of each lock."""

    def __init__(self, session: aiohttp.ClientSession, host: str, port: int, token: str) -> None:
        self._session = session
        self._url = f"ws://{host}:{port}/ha"
        self._headers = {"Authorization": f"Bearer {token}"}
        self._ws: aiohttp.ClientWebSocketResponse | None = None
        self._task: asyncio.Task | None = None
        self._ids = itertools.count(1)
        self._pending: dict[int, asyncio.Future] = {}
        self._listeners: list[Callable[[], None]] = []
        self.locks: dict[str, dict[str, Any]] = {}
        self.connected = False
        self.version: str | None = None

    async def test(self) -> None:
        """Connect once and disconnect: for the config flow."""
        try:
            ws = await self._session.ws_connect(self._url, headers=self._headers, timeout=10)
        except aiohttp.WSServerHandshakeError as err:
            if err.status == 401:
                raise InvalidAuth from err
            raise CannotConnect from err
        except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as err:
            raise CannotConnect from err
        await ws.close()

    def add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Call listener on every change; returns a function that removes it."""
        self._listeners.append(listener)
        return lambda: self._listeners.remove(listener)

    def _notify(self) -> None:
        for listener in list(self._listeners):
            listener()

    def start(self, create_task: Callable[..., asyncio.Task]) -> None:
        self._task = create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        if self._ws:
            await self._ws.close()

    async def _run(self) -> None:
        delay = 1
        while True:
            try:
                async with self._session.ws_connect(
                    self._url, headers=self._headers, heartbeat=30, timeout=10
                ) as ws:
                    self._ws = ws
                    delay = 1
                    _LOGGER.debug("Connected to the TTLock add-on")
                    async for msg in ws:
                        if msg.type == aiohttp.WSMsgType.TEXT:
                            self._handle(msg.json())
                        elif msg.type in (aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                            break
            except asyncio.CancelledError:
                raise
            except aiohttp.WSServerHandshakeError as err:
                _LOGGER.warning("TTLock add-on refused the connection (%s)", err.status)
            except (aiohttp.ClientError, asyncio.TimeoutError, OSError, ValueError) as err:
                _LOGGER.debug("TTLock add-on connection lost: %s", err)
            finally:
                self._ws = None
                self._fail_pending("Lost the connection to the TTLock add-on")
                if self.connected:
                    self.connected = False
                    self._notify()
            await asyncio.sleep(delay)
            delay = min(delay * 2, RECONNECT_MAX)

    def _fail_pending(self, error: str) -> None:
        for fut in self._pending.values():
            if not fut.done():
                fut.set_exception(CommandFailed(error))
        self._pending.clear()

    def _handle(self, msg: dict[str, Any]) -> None:
        kind = msg.get("type")
        data = msg.get("data") or {}
        if kind == "locks":
            self.version = data.get("version")
            self.locks = {lock["address"]: lock for lock in data.get("locks", [])}
            self.connected = True
            self._notify()
        elif kind == "lock":
            self.locks[data["address"]] = data
            self._notify()
        elif kind == "result":
            fut = self._pending.pop(data.get("id"), None)
            if fut and not fut.done():
                if data.get("ok"):
                    fut.set_result(None)
                else:
                    fut.set_exception(CommandFailed(data.get("error") or "Command failed"))

    async def command(self, address: str, action: str, value: Any = None) -> None:
        """Send a command (lock, unlock, autolock) and wait for the add-on's answer."""
        if not self._ws or self._ws.closed:
            raise CommandFailed("Not connected to the TTLock add-on")
        cmd_id = next(self._ids)
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[cmd_id] = fut
        await self._ws.send_json(
            {"type": "command", "data": {"id": cmd_id, "address": address, "action": action, "value": value}}
        )
        try:
            await asyncio.wait_for(fut, COMMAND_TIMEOUT)
        except asyncio.TimeoutError as err:
            raise CommandFailed("The lock did not answer in time") from err
        finally:
            self._pending.pop(cmd_id, None)

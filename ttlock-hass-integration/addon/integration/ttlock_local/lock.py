"""Lock entities."""

from __future__ import annotations

from typing import Any

from homeassistant.components.lock import LockEntity
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import TTLockConfigEntry
from .client import CommandFailed
from .const import LOCKED, UNLOCKED
from .entity import TTLockEntity, add_new_locks


async def async_setup_entry(
    hass: HomeAssistant, entry: TTLockConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    client = entry.runtime_data
    entry.async_on_unload(
        add_new_locks(client, async_add_entities, lambda a: [TTLockLock(client, a, None)])
    )


class TTLockLock(TTLockEntity, LockEntity):
    _attr_name = None  # the device's name

    _busy: str | None = None

    @property
    def is_locked(self) -> bool | None:
        state = self.data.get("locked")
        if state == LOCKED:
            return True
        if state == UNLOCKED:
            return False
        return None

    @property
    def is_locking(self) -> bool:
        return self._busy == "lock"

    @property
    def is_unlocking(self) -> bool:
        return self._busy == "unlock"

    async def _run(self, action: str) -> None:
        self._busy = action
        self.async_write_ha_state()
        try:
            await self._client.command(self._address, action)
        except CommandFailed as err:
            raise HomeAssistantError(str(err)) from err
        finally:
            self._busy = None
            self.async_write_ha_state()

    async def async_lock(self, **kwargs: Any) -> None:
        await self._run("lock")

    async def async_unlock(self, **kwargs: Any) -> None:
        await self._run("unlock")

"""Auto-lock delay."""

from __future__ import annotations

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.const import EntityCategory, UnitOfTime
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import TTLockConfigEntry
from .client import CommandFailed
from .entity import TTLockEntity, add_new_locks


async def async_setup_entry(
    hass: HomeAssistant, entry: TTLockConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    client = entry.runtime_data
    entry.async_on_unload(
        add_new_locks(
            client,
            async_add_entities,
            lambda a: [TTLockAutoLock(client, a, "autolock")],
        )
    )


class TTLockAutoLock(TTLockEntity, NumberEntity):
    """Seconds before the lock locks again by itself; 0 = off."""

    _attr_translation_key = "autolock"
    _attr_icon = "mdi:lock-clock"
    _attr_entity_category = EntityCategory.CONFIG
    _attr_mode = NumberMode.BOX
    _attr_native_min_value = 0
    _attr_native_max_value = 900
    _attr_native_step = 1
    _attr_native_unit_of_measurement = UnitOfTime.SECONDS

    @property
    def available(self) -> bool:
        # the lock's features are known after its first connection
        return super().available and bool(self.data.get("has_autolock"))

    @property
    def native_value(self) -> int | None:
        return self.data.get("autolock")

    async def async_set_native_value(self, value: float) -> None:
        try:
            await self._client.command(self._address, "autolock", int(value))
        except CommandFailed as err:
            raise HomeAssistantError(str(err)) from err

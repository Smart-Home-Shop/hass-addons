"""Base entity for a lock managed by the add-on."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from homeassistant.core import callback
from homeassistant.helpers.device_registry import CONNECTION_BLUETOOTH, DeviceInfo
from homeassistant.helpers.entity import Entity

from .client import TTLockClient
from .const import DOMAIN


def lock_id(address: str) -> str:
    """Same id as the old MQTT entities: the MAC without colons, lower case."""
    return address.replace(":", "").lower()


class TTLockEntity(Entity):
    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, client: TTLockClient, address: str, key: str | None) -> None:
        self._client = client
        self._address = address
        lid = lock_id(address)
        self._attr_unique_id = f"ttlock_{lid}" + (f"_{key}" if key else "")
        data = client.locks.get(address, {})
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, lid)},
            connections={(CONNECTION_BLUETOOTH, address)},
            name=data.get("name") or address,
            manufacturer=data.get("manufacturer"),
            model=data.get("model"),
            sw_version=data.get("firmware"),
        )

    @property
    def data(self) -> dict[str, Any]:
        return self._client.locks.get(self._address, {})

    @property
    def available(self) -> bool:
        return self._client.connected and self._address in self._client.locks

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(self._client.add_listener(self._changed))

    @callback
    def _changed(self) -> None:
        self.async_write_ha_state()


def add_new_locks(
    client: TTLockClient, async_add_entities: Callable, make: Callable[[str], list[Entity]]
) -> Callable[[], None]:
    """Add entities for each lock now and for locks paired later."""
    known: set[str] = set()

    @callback
    def check() -> None:
        new = [a for a in client.locks if a not in known]
        if new:
            known.update(new)
            async_add_entities([e for a in new for e in make(a)])

    check()
    return client.add_listener(check)

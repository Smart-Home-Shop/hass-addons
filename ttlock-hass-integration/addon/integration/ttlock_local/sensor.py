"""Battery and signal strength sensors."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import PERCENTAGE, SIGNAL_STRENGTH_DECIBELS_MILLIWATT, EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import TTLockConfigEntry
from .entity import TTLockEntity, add_new_locks


async def async_setup_entry(
    hass: HomeAssistant, entry: TTLockConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    client = entry.runtime_data
    entry.async_on_unload(
        add_new_locks(
            client,
            async_add_entities,
            lambda a: [
                TTLockBattery(client, a, "battery"),
                TTLockRssi(client, a, "rssi"),
                TTLockLastActivity(client, a, "last_activity"),
            ],
        )
    )


class TTLockBattery(TTLockEntity, SensorEntity):
    _attr_device_class = SensorDeviceClass.BATTERY
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_native_unit_of_measurement = PERCENTAGE

    @property
    def native_value(self) -> int | None:
        value = self.data.get("battery")
        return value if isinstance(value, int) and value >= 0 else None


class TTLockRssi(TTLockEntity, SensorEntity):
    _attr_device_class = SensorDeviceClass.SIGNAL_STRENGTH
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS_MILLIWATT

    @property
    def native_value(self) -> int | None:
        value = self.data.get("rssi")
        return value if isinstance(value, int) and value < 0 else None


class TTLockLastActivity(TTLockEntity, SensorEntity):
    """The newest entry of the lock's activity log ("Unlocked with fingerprint")."""

    _attr_translation_key = "last_activity"
    _attr_icon = "mdi:history"

    @property
    def _op(self) -> dict[str, Any] | None:
        return self.data.get("last_operation")

    @property
    def native_value(self) -> str | None:
        op = self._op
        return op["text"][:255] if op else None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        op = self._op
        if not op:
            return None
        return {k: op.get(k) for k in ("method", "category", "user", "time", "record")}

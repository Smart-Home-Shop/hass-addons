"""TTLock (local): locks managed by the TTLock add-on, without MQTT."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_HOST, CONF_PORT, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .client import TTLockClient
from .const import CONF_TOKEN

PLATFORMS = [Platform.LOCK, Platform.NUMBER, Platform.SENSOR]

type TTLockConfigEntry = ConfigEntry[TTLockClient]


async def async_setup_entry(hass: HomeAssistant, entry: TTLockConfigEntry) -> bool:
    client = TTLockClient(
        async_get_clientsession(hass),
        entry.data[CONF_HOST],
        entry.data[CONF_PORT],
        entry.data.get(CONF_TOKEN, ""),
    )
    entry.runtime_data = client
    client.start(lambda coro: entry.async_create_background_task(hass, coro, "ttlock_local"))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: TTLockConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        await entry.runtime_data.stop()
    return unloaded

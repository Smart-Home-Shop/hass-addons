"""Config flow: discovered from the add-on, or entered by hand."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.helpers.aiohttp_client import async_get_clientsession

try:
    from homeassistant.helpers.service_info.hassio import HassioServiceInfo
except ImportError:  # Home Assistant before 2025.1
    from homeassistant.components.hassio import HassioServiceInfo

from .client import CannotConnect, InvalidAuth, TTLockClient
from .const import CONF_TOKEN, DEFAULT_HOST, DEFAULT_PORT, DOMAIN


class TTLockConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    def __init__(self) -> None:
        self._discovered: dict[str, Any] = {}

    async def _test(self, data: dict[str, Any]) -> str | None:
        client = TTLockClient(
            async_get_clientsession(self.hass), data[CONF_HOST], data[CONF_PORT], data.get(CONF_TOKEN, "")
        )
        try:
            await client.test()
        except InvalidAuth:
            return "invalid_auth"
        except CannotConnect:
            return "cannot_connect"
        return None

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        errors: dict[str, str] = {}
        if user_input is not None:
            if not (error := await self._test(user_input)):
                return self.async_create_entry(title="TTLock", data=user_input)
            errors["base"] = error
        schema = vol.Schema(
            {
                vol.Required(CONF_HOST, default=DEFAULT_HOST): str,
                vol.Required(CONF_PORT, default=DEFAULT_PORT): int,
                vol.Required(CONF_TOKEN): str,
            }
        )
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    async def async_step_hassio(self, discovery_info: HassioServiceInfo) -> ConfigFlowResult:
        config = discovery_info.config
        self._discovered = {
            CONF_HOST: config.get("host", DEFAULT_HOST),
            CONF_PORT: int(config.get("port", DEFAULT_PORT)),
            CONF_TOKEN: config.get("token", ""),
        }
        # one add-on: a new token (e.g. after a reinstall) updates the existing entry
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured(updates=self._discovered)
        return await self.async_step_hassio_confirm()

    async def async_step_hassio_confirm(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if not (error := await self._test(self._discovered)):
                return self.async_create_entry(title="TTLock", data=self._discovered)
            errors["base"] = error
        return self.async_show_form(step_id="hassio_confirm", errors=errors)

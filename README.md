> **Smart Home Shop fork** of [kind3r/hass-addons](https://github.com/kind3r/hass-addons), kept building on current
> Home Assistant: it declares its base images (`build.yaml`), because the Supervisor no longer supplies a default `BUILD_FROM`.
> Tested with an ESP32-S3 BLE gateway over the `noble` websocket gateway option.

# ttlock-hass-integration

> **Unfortunately I am unable to maintain the project at the moment**. There are multiple variations of TTLocks that behave differently, also BLE communication is very unstable making things very difficult.  

**Work In Progress**: Manage and operate TTLock biometric locks locally from Home Assistant without the need of a gateway or the TTLock cloud.

## Features:
- Pair / reset locks  
- Manage permanent credentials (PIN codes, IC Cards, Fingerprints)  
- Lock / unlock  
- HA integration as a `lock` device

Please see [ttlock-hass-integration/README.md](./ttlock-hass-integration/README.md) for more information.  

To install add [https://github.com/Smart-Home-Shop/hass-addons](https://github.com/Smart-Home-Shop/hass-addons) to your **Supervisor** -> **Add-on Store** -> **Repositories**.

## License

Apache License 2.0, as upstream: see [ttlock-hass-integration/LICENSE.md](./ttlock-hass-integration/LICENSE.md).
Original work © Emanuel Posescu ([kind3r](https://github.com/kind3r)). Changes made in this fork are listed in the
[changelog](./ttlock-hass-integration/CHANGELOG.md). The add-on installs [ttlock-sdk-js](https://github.com/kind3r/ttlock-sdk-js),
which is GPL-3.0.

## ESP32 gateway firmware
[esp32-gateway](esp32-gateway) is firmware for an ESP32-S3 + W5500 board that acts as a network
Bluetooth gateway for the TTLock add-on (Ethernet with WiFi fallback, status page, updates from the
add-on). GPL-3.0-or-later.

**Set up a gateway (new site):** open the [web installer](https://smart-home-shop.github.io/hass-addons/) in Chrome or Edge, plug the board in
with USB and press **Install**. The same page connects to the board to set Wi-Fi and read the address and key
the add-on needs. Firmware builds are also on the [releases page](https://github.com/Smart-Home-Shop/hass-addons/releases)
(tags `gateway-v*`).

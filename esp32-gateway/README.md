# TTLock BLE gateway (ESP32-S3 + W5500)

Lets the [TTLock Home Assistant add-on](https://github.com/kind3r/hass-addons) reach TTLock locks over Bluetooth through this board, using wired Ethernet. It speaks the
noble-over-websocket protocol of [kind3r/esp32-ble-gateway](https://github.com/kind3r/esp32-ble-gateway),
so the add-on's `gateway: noble` option works with it unchanged. The lock protocol
itself runs in the add-on ([ttlock-sdk-js](https://github.com/kind3r/ttlock-sdk-js)).
The ESP32 only relays BLE.

Pairing a lock to the add-on takes it off the TTLock app/cloud: a lock has one admin.

## Board

"ESP Ethernet Interface V2": ESP32-S3-WROOM-1-N8R2, W5500 (CS 13, SCK 12, MOSI 10,
MISO 11, RST 9, INT 8), CP2102N on UART0, WS2812 on GPIO38. These pins are set in `platformio.ini`.

## Build and flash

**Without building:** the [web installer](https://smart-home-shop.github.io/hass-addons/) (Chrome or Edge, USB cable) flashes the latest
release, then connects to the board over serial to set Wi-Fi and show the add-on settings (address and key).
It is built from `web/index.html` by `.github/workflows/gateway-firmware.yml`, which runs on every push to
`master` that touches this folder: it builds the firmware, deploys the installer to GitHub Pages and, the first
time a `FW_VERSION` is seen, publishes a `gateway-v<version>` release with the full image (`*.factory.bin`,
flash at 0x0) and the update image (`*.ota.bin`).

**From source:**

    pio run -t upload --upload-port /dev/ttyUSB0
    pio device monitor          # serial console, 115200

The first flash has to be over USB. After that the TTLock add-on can update the gateway
over the network (Gateway page → Update).

## Firmware updates over the network

The add-on bundles the firmware for each board it knows (`addon/firmware/manifest.json`,
keyed by the board ID in `/api/status`) and offers it when the gateway runs a different
version. To publish a new version, bump `FW_VERSION` in `src/main.cpp` and run
`tools/release.sh`, which builds the image and copies it and its manifest into the add-on.

The gateway's side, on port 80:

    GET  /api/ota/challenge  ->  {"challenge": "<32 hex>"}     single use, valid 60 s
    POST /api/ota            body: the raw firmware image
         X-Auth: <hex>       AES-128-CBC of "user:pass", key = the gateway key,
                             IV = the challenge, zero padding (the websocket login)
         X-MD5:  <32 hex>    MD5 of the image; checked when given

The image goes to the inactive OTA slot and is verified (MD5 and the image's own
SHA-256) before the gateway switches to it, so a failed or interrupted upload leaves the
current firmware running. Only someone with the gateway key can update it.

## Status page

`http://<ip>/` is a read-only page showing the network, the add-on connection, lock
connections and nearby TTLock locks (signal, battery, locked/unlocked, ready to pair).
The same data is at `/api/status` as JSON. It never shows the key or login.
When no add-on is connected the gateway keeps a TTLock-only scan running, so the page
can help you choose where to put the gateway.

## Serial console

`status` prints the IP address and the exact options to paste into the add-on. Other
commands: `name`, `key`/`newkey`, `login <user> <pass>`, `wifi <ssid> [pass]`
(fallback when Ethernet has no IP after 20 s), `ota <password>` (Arduino OTA from
PlatformIO, for development; the add-on doesn't need it), `reboot`.

A random AES key is generated on first boot and kept in NVS.

## Add-on options

    gateway: noble
    gateway_host: <ip from status>
    gateway_port: 8080
    gateway_key: <key from status>
    gateway_user: admin
    gateway_pass: admin

## LED

| colour        | meaning                          |
|---------------|----------------------------------|
| orange        | booting                          |
| red, blinking | no network                       |
| blue          | network up, add-on not connected |
| green         | add-on connected                 |
| cyan          | connected to a lock              |
| purple        | firmware update in progress      |

## Testing without Home Assistant

`tools/probe.mjs` logs in exactly as the add-on does, then lists TTLock adverts;
`tools/gatt.mjs` connects to one lock and walks its services like the SDK does:

    cd tools && npm install && node probe.mjs <ip> <key>
    node gatt.mjs <ip> <key> <lock address>

`tools/gw-host.mjs` points the TTLock add-on at a new gateway address (for example after moving
the gateway from Wi-Fi to Ethernet): it tests the login, saves, and the add-on restarts. It goes
through Home Assistant ingress with a long-lived token and never prints the gateway key:

    HA_HOST=<ha ip>:8123 HA_TOKEN=<token> node gw-host.mjs <add-on ingress_url> <new gateway ip>

`tools/w5500-probe` is a small sketch that tries common W5500 pinouts, for boards whose
pins aren't documented.

## Differences from kind3r's firmware

- Wired Ethernet with WiFi fallback; no HTTPS config portal (use the serial console).
- NimBLE-Arduino 2.x and arduino-esp32 4.x (pioarduino).
- Handles `disconnect` and `updateRssi`, which the original ignored.
- NimBLE callbacks are queued and sent from the main loop, not from the BLE task.
- Scan results are filtered by the add-on's service UUIDs (TTLock = 0x1910).
- Clients that don't log in within 10 s are dropped; login is configurable.
- Lock connections finish within ttlock-sdk-js's 10 s connect timeout (retries share an
  8.5 s budget), so a slow connect isn't reported as connected after the SDK gave up.
- Firmware updates over the network, authenticated with the gateway key.

## License

GPL-3.0-or-later (see `LICENSE`). This firmware is a port of
[kind3r/esp32-ble-gateway](https://github.com/kind3r/esp32-ble-gateway) (GPL-3.0, © Emanuel Posescu):
it keeps that project's websocket protocol and its overall structure, rewritten for NimBLE 2.x,
arduino-esp32 4.x and W5500 Ethernet.

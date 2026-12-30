## How to use
1. Install and start the add-on. It installs the TTLock (local) integration into `custom_components`;
   restart Home Assistant when it asks, then add the discovered **TTLock** under Settings > Devices & services.
2. Start the add-on and open **TTLock** from the sidebar.
3. If you use a network gateway (such as the ESP32 BLE gateway), press the gateway icon at the top right:
   **Find gateways** or enter its address, paste its key, **Test**, then **Save and restart**.
4. Delete the lock from the TTLock app (or factory-reset it). A lock can only belong to one account; the home
   screen lists locks that are still paired elsewhere.
5. Touch the lock's keypad to wake it, press **Scan for locks**, then **Pair**.
6. The lock appears in Home Assistant as a `lock` with battery and signal sensors.

## Notifications
Press the bell at the top right of the home page to have lock events sent to you. **Send to** takes any Home
Assistant notify entity or action (`notify.mobile_app_my_phone`, a Telegram or email notifier, ...); the ones
Home Assistant has are offered as you type. Any other action works too, for example `script.door_alert`: it is
called with `title` (the lock's name) and `message` ("Unlocked with fingerprint (Paul) at 16:17"). Choose which
events to hear about (unlocks, refused attempts, locks), **Send a test**, then **Save**.

The add-on reads the lock's events as soon as it sees the lock lock or unlock, so a message usually arrives
within a few seconds. Events read late (the lock or gateway was out of reach) arrive as one summary. PIN digits
are never sent.

## Gateway firmware updates
The add-on carries the firmware for the ESP32 gateway. When the gateway runs a different version, the
Gateway page offers it with an **Update** button. The gateway checks the add-on's key, installs the new
firmware alongside the current one and only switches once it is verified, so a failed update leaves it
running the old firmware. Gateways on firmware older than 0.3.0 need one update over USB first. The
firmware source is in [esp32-gateway](https://github.com/Smart-Home-Shop/hass-addons/tree/master/esp32-gateway).

## Known issues
- Some locks send replies with a wrong checksum. The add-on accepts such a reply only when it decrypts
  with the lock's key and matches the command sent, so **Ignore bad checksums** should stay off.
- Low BLE signal (which seems to be the case in general) can lead to
  - sometimes failing to pair the lock (make sure you can reset it to factory defaults)
  - failure to read all credentials
  - failure to discover paired locks at startup
- Unable to edit fingerprint validity inteval

## Gateway options

If your HA host does not have a Bluetooth adapter, you can use another computer/PI/ESP32 (in the near future) as a gateway. This is not related to the TTLock G2 gateway.  

The web UI is the easiest way to set the gateway up. You can also use the Configuration tab:
```yaml
gateway: "noble"
gateway_host: "192.168.1.10"
gateway_port: 8080
gateway_key: "00112233445566778899aabbccddeeff"
gateway_user: "admin"
gateway_pass: "admin"
```

An ESP32 can act as the gateway, using firmware that speaks the protocol of
[kind3r/esp32-ble-gateway](https://github.com/kind3r/esp32-ble-gateway). Such gateways usually listen on port 8080, not 80.

Please see [ttlock-sdk-js Gateway option](https://github.com/kind3r/ttlock-sdk-js#gateway-option) for running an example gateway server. I am currently working on porting this server to run on ESP32 devices.  

## Other options

Sometimes the lock just does not want to send the right CRC even tho the packet contains the proper data. In such cases enabling `ignore_crc` will tell the addon not to fail when bad CRC messages are received.  

```yaml
ignore_crc: true // ignore bad CRC in responses from lock
debug_communication: true // log BLE communication messages to and from the lock
gateway_debug: true // log websocket messages to and from the gateway
```




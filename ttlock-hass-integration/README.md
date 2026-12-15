# Home Assistant Add-on TTLock

> This is a **WORK IN PROGRESS**. Help with testing and report bugs [here](https://github.com/Smart-Home-Shop/hass-addons/issues).

## Requirements
- Bluetooth near the locks: either a Bluetooth adapter on the Home Assistant machine
  ([@abandonware/noble](https://github.com/abandonware/noble) compatible), or a network gateway such as the
  ESP32 BLE gateway, which can sit right next to the locks

## Features
- Web UI (TTLock in the sidebar), works on phones, light and dark
  - Gateway setup: find gateways on the network, test the key, save and restart
  - Pair and unpair locks; see which nearby locks are still paired to another account (e.g. the TTLock app)
  - Lock / unlock
  - PIN codes, IC cards and fingerprints, with validity periods
  - Auto-lock time, sound on/off, passage mode hours, keypad display and super PIN
  - Pair TTLock wireless keypads (with the ESP32 gateway)
  - Delete all PINs, cards or fingerprints at once
  - Keeps the lock's clock set
  - Activity log in plain English
- Home Assistant entities through the bundled TTLock (local) integration, which the add-on installs and
  Home Assistant discovers: lock, battery, signal strength, auto-lock time, last activity; unavailable when the add-on stops. No MQTT broker needed

## Screenshots

### Locks
![Locks](img/home.png)

### Gateway setup
![Gateway setup](img/gateway.png)

### Lock settings
![Lock settings](img/settings.png)

### HA device
![HA device](img/ha1.png)  


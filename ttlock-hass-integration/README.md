# Home Assistant Add-on TTLock

> This is a **WORK IN PROGRESS**. Help with testing and report bugs [here](https://github.com/Smart-Home-Shop/hass-addons/issues).

## Requirements
- An MQTT broker (the Mosquitto add-on) to get the locks into Home Assistant
- Bluetooth near the locks: either a Bluetooth adapter on the Home Assistant machine
  ([@abandonware/noble](https://github.com/abandonware/noble) compatible), or a network gateway such as the
  ESP32 BLE gateway, which can sit right next to the locks

## Features
- Web UI (TTLock in the sidebar), works on phones, light and dark
  - Gateway setup: find gateways on the network, test the key, save and restart
  - Pair and unpair locks; see which nearby locks are still paired to another account (e.g. the TTLock app)
  - Lock / unlock
  - PIN codes, IC cards and fingerprints, with validity periods
  - Auto-lock time, sound on/off
  - Activity log in plain English
- Home Assistant entities via MQTT discovery: lock, battery, signal strength; unavailable when the add-on stops

## Screenshots

### Locks
![Locks](img/home.png)

### Gateway setup
![Gateway setup](img/gateway.png)

### Lock settings
![Lock settings](img/settings.png)

### HA device
![HA device](img/ha1.png)  


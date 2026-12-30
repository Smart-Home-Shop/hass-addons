# Changelog

## [0.14.0] - 2026-12-30
- Notifications: get a message when a lock is unlocked, when an attempt is refused (wrong PIN, unknown card or
  fingerprint) and, if you want, when it is locked. Choose where they go under the bell on the home page: any Home
  Assistant notify entity or action (phone app, Telegram, email, ...), or another action such as a script, which is
  called with a title and a message. The message names the lock, what happened and when; PIN digits are never sent.
  A backlog read after the lock was out of reach arrives as one summary, not one message per event
- Fixed: the activity log could go a day or two without updating until Refresh was pressed. The add-on read new
  events only when the lock's "new events" flag switched on; after one missed read the flag stayed on and nothing
  more was read. New events are now read whenever the lock is seen to lock or unlock, a failed read is retried
  (three times while the lock is awake, then every few minutes), and the read no longer depends on the flag
- The locked/unlocked state now changes only on events that are new, not on ones already in the log

## [0.13.1] - 2026-12-27
- No changes from 0.12.2 (0.13.0 was withdrawn)

## [0.12.2] - 2026-12-22
- A timed PIN or card that is already valid shows as "Until <end>" (the lock stores a start that has passed as the
  year 2000)

## [0.12.1] - 2026-12-22
- Fixed the cause of most random failures: the checksum on about one command in nine was wrong. TTLock's locks and
  app use a checksum table that differs from the standard one in a single entry, and the library this add-on is built
  on used the standard table. The lock rejected those commands ("Could not unlock", "PIN operation failed"), and
  the same share of the lock's replies looked corrupt. The PIN list of a lock could fail at the same point every
  time, hiding PINs that still opened the door

## [0.12.0] - 2026-12-22
- Timed PINs: a new PIN can be given a start and an end (Access > Add PIN > switch off Permanent). The list shows
  each PIN as Permanent, Timed, Expired or Not yet valid
- PINs are now added the way the TTLock app adds them. The add-on used a different PIN type with a malformed
  command, which some locks (S31) accepted only some of the time
- After adding, changing or deleting a PIN the add-on reads the lock's PIN list back and checks the change is really
  there. "Success" with no PIN on the lock can no longer happen: you get an error saying what went wrong
- When the lock refuses a PIN it says why ("That PIN is already on the lock", "PIN memory is full", ...)
- Fixed: when reading the PIN, card or fingerprint list failed part-way (connection dropped, login failed), the
  add-on showed an empty or partial list as if it were the lock's real contents, so PINs that still opened the door
  could be missing from the list. A failed read now shows as failed, with a Retry
- A PIN that was changed is listed by the code that works now, not the one it was created with

## [0.11.0] - 2026-12-15
- Wireless keypads: pair a TTLock wireless keypad to a lock from the add-on (Settings > Wireless keypads > Find a
  keypad, then hold the keypad's pairing button). Needs the ESP32 gateway, and only shows for locks that report
  wireless keypad support. Multifunction keypads (which pair through the lock) are not supported yet
- The keypad search runs alongside the lock scan and puts the scan back as it was afterwards

## [0.10.0] - 2026-12-14
- Passage mode: set the hours, per weekday, when the door stays open once unlocked (Settings > Schedule and keypad)
- Keypad: show or hide the digits while a PIN is typed; see and change the super PIN
- Delete all PINs, all cards or all fingerprints in one go (Settings > Danger zone)
- The lock's clock is set once a day while connected. Timed PINs and cards, activity log times and "key expired"
  refusals all depend on it, and nothing set it after pairing
- Settings only offer what the lock supports, from the feature list it reports
- Home Assistant: new **Auto-lock** setting (seconds, 0 = off) and **Last activity** sensor ("Unlocked with
  fingerprint", with method, name and time). PIN digits are never sent to Home Assistant
- Fixes in the ttlock-sdk-js library (patched at build time): reading passage mode froze the add-on when the lock
  held more than one entry, and the keypad display setting couldn't be read while it was off

## [0.9.1] - 2026-12-14
- When a lock refuses to lock or unlock, the add-on and Home Assistant now say why (for example "double-locked
  from inside", "frozen", "battery too low"), using the error code the lock sends. Before, every refusal was
  reported as "out of range or asleep"

## [0.9.0] - 2026-12-14
- No more MQTT: the add-on no longer needs a broker or the MQTT integration. Locks reach Home Assistant through
  the bundled TTLock (local) integration, which talks to the add-on directly over a token-protected WebSocket
  - The add-on copies the integration into `custom_components` (and updates it with each release); restart
    Home Assistant once when the notification asks, then add the discovered TTLock under Devices & services
  - Same entities as before: lock (shows locking/unlocking while a command runs, and errors when it fails),
    battery, signal strength (disabled by default)
  - Upgrading: delete the old TTLock devices from the MQTT integration (this also clears their retained
    discovery messages), then set up TTLock (local). Entity IDs may need renaming back if the old ones were taken
- The `debug_mqtt` option is gone

## [0.8.0] - 2026-12-13
- Faster lock commands: an unlock took about 8 seconds, almost all of it connecting. Now about 2 to 3 seconds
  - Gateway firmware 0.4.1 (offered on the Gateway page) remembers each lock's Bluetooth layout instead of
    rediscovering it on every connect, uses faster connection timing, and no longer cuts connect attempts short
  - The lock's name, model and firmware strings are read once per add-on start instead of on every connect
- Activity opens instantly from the saved history, which the add-on keeps up to date by itself. Refresh still asks
  the lock straight away. Older history is read in the background, a little at a time while the lock is idle
- The Access tab opens instantly from a saved copy of the PIN codes, cards and fingerprints, updated after every
  change made here and re-checked with the lock once a day (changes made on the keypad itself show up then, or
  on Refresh). It shows when it was last checked
- The gateway's status page lists recent lock connections with their timings
- Log lines have timestamps

## [0.7.3] - 2026-12-13
- Fix adding a PIN with a start and end date: it always failed with "offset out of range" (a bug in the
  ttlock-sdk-js library, now patched at build time). Permanent PINs were not affected
- The auto-lock time is read from the lock after a restart, instead of showing as unknown until changed

## [0.7.2] - 2026-12-13
- Activity log: the history is now read in order and saved, so it's only fetched once. Before, opening Activity
  made the add-on ask the lock for every record number it hadn't seen, three times each; on a lock with a long
  history that took many minutes and held up every other command, including unlock
- Reading older history stops as soon as another command is waiting, and continues next time ("Read more")
- Unpairing a lock also removes its saved history

## [0.7.1] - 2026-12-13
- Lock and Unlock buttons show as busy while a command runs, including one sent from Home Assistant
- The lock page no longer shows the same activity twice

## [0.7.0] - 2026-12-13
- Live progress for everything that talks to a lock: the operation, its current step (connecting, logging in,
  reading PIN codes: 12 read, pairing: creating the admin key, ...), a running timer, how many operations are
  waiting, and advice when a step runs long. Shown on the lock cards, the lock page, Access, Activity and pairing
- Hide locks that aren't yours (e.g. a neighbour's) with "Not mine – hide"; hidden locks can be shown again

## [0.6.4] - 2026-12-13
- Gateway firmware updates: a stalled upload is detected within 30 s and retried once automatically (the
  gateway keeps its current firmware until a complete, verified image has arrived)
- The firmware check reads the gateway's status fresh instead of using a stale reading after a restart

## [0.6.3] - 2026-12-13
- Fix paired locks missing from the list when they were found during a scan, or when the first connect
  after startup failed (e.g. the lock was asleep)
- Bundles gateway firmware 0.3.2: the gateway registers on the network as "ttlock-gw-xxxx" instead of
  the default "esp32-xxxxxx"

## [0.6.2] - 2026-12-13
- Bundles gateway firmware 0.3.1 (first release delivered by network update)

## [0.6.1] - 2026-12-13
- Operations on a lock are queued and run one at a time: an unlock no longer fails with "Command already
  in progress" when it arrives while the add-on reads new events, and a background read no longer
  disconnects the lock in the middle of a command

## [0.6.0] - 2026-12-13
- Bad checksums are now checked rather than ignored: a reply is accepted only if it decrypts with the
  lock's key and matches the command sent, so "Ignore bad checksums" can stay off. Fixes the S31, which
  repeats a stale checksum on error replies
- Fewer resends on a bad checksum (they made some locks drop the connection)
- Locks that refuse to report their sound setting are no longer asked on every connect
- Gateway firmware updates from the add-on: the ESP32 gateway firmware is bundled and offered on the
  Gateway page when the gateway runs a different version (gateway firmware 0.3.0 or later)
- ttlock-sdk-js pinned to 0.3.14; the library is patched at build time (addon/patches/apply.js)

## [0.5.1] - 2026-12-13
- Fix lock/unlock failing with "Command already in progress": status reports no longer query the lock
  (locks that never answer a query, such as the S31's sound setting, re-sent it on every connect)
- Trim padding from lock names

## [0.5.0] - 2026-12-13 (Smart Home Shop fork)
- New web UI: rewritten without a build step (Preact + htm), light/dark, works on phones
- Gateway setup in the web UI: find gateways on the network (mDNS), test the key, save and restart; overrides the Configuration tab
- Gateway health on the home screen (online, network, firmware, locks it can hear) for gateways that serve /api/status
- Shows locks that are still paired to another account (e.g. the TTLock app), with what to do
- Clear messages when pairing, locking or unlocking fails
- Activity log: plain-English descriptions, filters, grouped by day
- MQTT: availability (entities go unavailable when the add-on stops), battery updates now reach Home Assistant,
  modern entity naming, discovery re-sent when Home Assistant restarts
- Defaults: gateway port 8080, user/password admin

## [0.4.12] - 2026-12-13 (Smart Home Shop fork)
- Build on current Home Assistant: declare base images in build.yaml (the Supervisor no longer supplies BUILD_FROM)
- Drop the armhf, armv7 and i386 builds; Home Assistant no longer publishes base images for them

## [0.4.11] - 2021-05-06
- Bump SDK in attempt at fixing connect limbo

## [0.4.0] - 2021-03-27
- Monitor advertisement packets to detect lock/unlock status updates (detects unlock events using pin, fingerprint or card)
- Discovery should be more reliable now
- View operation log
- Optimise communication with the lock
- Add lock unpair
- Fixes on settings save

## [0.3.2] - 2021-03-16
- Fix some bugs related to aliases when adding a new card or fingerprint

## [0.3.1] - 2021-03-08
- Add aliases (friendly names) to cards and fingerprints

## [0.3.0] - 2021-01-22
- New layout separating settings and credentials
- Manage lock sound

## [0.2.31] - 2021-01-21
- Bump SDK for fixing gateway disconnection issues

## [0.2.24] - 2021-01-20
- Bump SDK for switch feature fix and remote unlock error during pairing
- Stop scan after a new unpaired lock is found
- Option to debug gateway messages (`gateway_debug: true` in config)

## [0.2.21] - 2021-01-17
- Bump SDK for stability fixes

## [0.2.19] - 2021-01-16
- Auto-lock management

## [0.2.16] - 2021-01-16
- Basic config editing UI for saving/restoring lock pairing data
- Option for communication debug (`debug_communication: true` in config)

## [0.2.12] - 2021-01-16
- Persist device state between HA restarts
- Option for MQTT debug (`debug_mqtt: true` in config)

## [0.2.11] - 2021-01-15
- Filter credentials type availability based on lock features
- Force noble in websocket mode to avoid missing BLE adapter
- Unstable connection fixes from SDK
- Status updates to all clients
- Reduce scan interval
- Option to ignore CRC errors (`ignore_crc: true` in config)

## [0.2.7] - 2021-01-12
- Add support for BLE Gateway (not TTLock G2 gateway)

## [0.1.1] - 2021-01-08
- Possible fix for discovering unpaired locks
- Debug found locks

## [0.1.0] - 2021-01-05
Initial release
# Changelog

## [1.3.1] - 2026-12-30

One tap now sends one command to the door. The app reconnects by itself after a restart or a power cut, and checks that it is talking to the right opener.

## [1.3.0] - 2026-12-29

### Changed
- **Works with stock firmware out of the box.** Konnected ships the ESPHome native API without an encryption key.
  The app now connects to it without one, and uses the web server only if the native API refuses. Entering a key
  is only needed for a GDO blaQ adopted in ESPHome, which builds one into the firmware.
- That connection also stops the device's restarts: ESPHome reboots after 15 minutes without a native API client.
- Settings, flow card, notification, store text and messages are translated into all 12 languages.

### Fixed
- **Automatic discovery** required `web_api=true` in the mDNS record, which Konnected's `mdns.yaml` does not
  announce. It now matches the project name `konnected.garage-door-gdov2-q`.
- **Offline devices** kept showing their last state. After a minute without connection the device is marked
  unavailable, and the app reconnects by itself, also when the GDO blaQ was off when Homey started.
- The web server password was shown in clear text in the device settings.

### Removed
- The "Factory reset" button, which had no function behind it.

## [1.2.2] - 2026-12-19

### Added
- **Firmware check.** On every native API connect and once a day the app compares the firmware the GDO blaQ
  reports (ESPHome project name and version) with the newest stable build for the same model in Konnected's
  releases on GitHub. Device settings show both versions under "Firmware". When a newer build appears, Homey
  sends one notification and fires the new flow trigger "A firmware update is available" (tokens: installed,
  latest), once per version. The app does not flash anything; update with ESPHome.

## [1.2.1] - 2026-12-06

### Fixed
- **Motor running** stayed off while the door moved: the GDO blaQ's "Motor" binary sensor does not toggle on
  every opener (permanently off on the Security+ 2.0 opener tested). The capability now also follows the cover's
  `current_operation` (OPENING / CLOSING / IDLE), on both the web server and the native API transport.

## [1.2.0] - 2026-12-06

### Changed
- **New app identity**: published as **GDO blaQ** (`re.bluco.gdoblaq`) by CyB0rgg, continuing Tim Bellette's
  `io.konnected.blaq` (GPL-3.0, upstream unmaintained since March 2025). Homey treats this as a new app:
  devices from `io.konnected.blaq` must be re-paired.

### Added
- **ESPHome native API transport** (`lib/Konnected/NativeApi.ts`, using `@2colors/esphome-native-api`): set the
  device's API encryption key in the new "ESPHome native API" device setting and the app connects to TCP 6053
  with Noise encryption, the interface Home Assistant uses.
  - Keeps a persistent API connection, which satisfies ESPHome's API reboot watchdog: the GDO blaQ restarts when
    no API client is connected, which previously forced users to keep Home Assistant attached.
  - Independent of the web server's URL and entity id format (the 1.7.0 breakage behind 1.1.0).
  - Native entity states are translated into the web server's payloads and fed to the existing dispatcher, so all
    capabilities, events and flows behave exactly as with the web server.
- Changing the key switches transport live (no re-pairing): the device re-binds its API listeners and reconnects.
  Without a key the web server is used, as before.

## [1.1.1] - 2026-12-06

### Changed
- **Synced status**: new capability `gdo_synced` ("Synced: Yes/No") replaces `alarm_generic.not_synced`
  ("Sync issue: No", a double negative). The device no longer forces it to "not synced" on start-up; it
  reflects what the device reports.
- **Wall button**: `alarm_generic.wall_button` ("Wall button pressed: Yes/No") replaces
  `alarm_contact.wall_button`, which displayed the button as "Open/Closed".
- **Main page**: the door toggle is titled "Garage door" (was the generic "Closed"); "Learn remote" and
  "Toggle Only" are hidden from the device page (setup switches, still usable in flows), leaving Garage door,
  Garage Light and Remote lockout in the selector.
- Titles: "Door open" for the quick-action/flow capability (was "Turned on"), "Remote lockout" (was "Remote Lock"), "Obstruction detected", "Door position", "Pre-close warning".
- Re-sync, Reset door timings, Restart and Factory reset are maintenance actions instead of device page buttons.

### Migration
- Existing devices are migrated on start-up: the replaced capabilities are removed, new ones added and the
  manifest's capability options re-applied, so no re-pairing is needed. Flows using the old "sync issue" or
  wall button contact cards must be re-pointed to the new cards.

## [1.1.0] - 2026-12-06

### Fixed
- **GDO blaQ firmware 1.7.0 / ESPHome 2026.11 compatibility**: newer ESPHome web servers identify entities by
  friendly name (`cover/Garage Door`, URL `/cover/Garage%20Door`) instead of object id (`cover-garage_door`,
  URL `/cover/garage_door`) and return 404 for the old URLs. The app ignored every state update and all
  commands failed, so the device looked frozen in Homey; pairing's connection check failed as well.
  - New `lib/Konnected/EntityIds.ts`: maps name-based event ids to the existing object-id form using ESPHome's
    object id rule, and translates request paths to the name-based URL (names learned from the device's own
    events, with a table of known GDO blaQ entity names as fallback).
  - Requests try the name-based URL first and fall back to the object-id URL on 404, so older firmware keeps working.
- `tsconfig.json` now excludes `.homeybuild`, `node_modules` and `test` (a second `tsc` run failed with TS5055).

### Added
- Unit tests for the entity id mapping (`npm test`, Node's built-in test runner).

### Added (manual IP input)
- **Manual IP Input**: New pairing capability for devices that cannot be discovered via mDNS
  - Discovery method selection view allowing users to choose between automatic and manual discovery
  - Manual IP input form with real-time connection validation
  - Support for password-protected devices with authentication flow
  - Enhanced pairing flow with comprehensive error handling
  - Full internationalization support for 12 languages
- **Contributors**: CyB0rgg <dev@bluco.re>

### Fixed (manual IP input)
- **Critical SSE Connection Bug**: Fixed `onSettings()` method in `KonnectedDevice.ts` that was breaking real-time updates for manual devices
- **Sync Status UX**: Changed confusing "Not Synced" label to intuitive "Sync Issue"
  - Before: "Not Synced: No" (confusing double negative)
  - After: "Sync Issue: No" (clear - no sync issue means synced)

### Changed (manual IP input)
- Enhanced device initialization for manual devices with proper connection triggering
- Updated pairing sequence to include new discovery method selection
- Added localization strings for new UI elements in all supported languages

### Technical details (manual IP input)
- **Files Modified**: 18 files (7 core + 12 locale files)
- **Files Added**: 4 new files (2 pairing views + changelog + documentation)
- **Backward Compatibility**: 100% - no breaking changes
- **Network Support**: Now works with complex network setups, VLANs, and firewalls
- **Internationalization**: Complete support for EN, NL, DE, FR, ES, IT, SV, NO, DA, PL, RU, KO


# GDO blaQ for Homey

Homey app for the Konnected GDO blaQ garage door opener (GDOv2-Q), maintained by CyB0rgg. Community app, not made
by or affiliated with Konnected Inc.

It continues **io.konnected.blaq** by Tim Bellette (GPL-3.0), last changed in March 2025. New since then: support for
GDO blaQ firmware 1.7 / ESPHome 2026, connection over the ESPHome native API, pairing by IP address, working
discovery and a cleaner device page. See [CHANGELOG.md](CHANGELOG.md).

Thanks to [@EricJilot](https://github.com/EricJilot) for the door command and reconnect fixes in 1.3.1, tested on his own
door.

## How it connects

1. **ESPHome native API** (TCP 6053), the interface Home Assistant uses. Konnected's firmware offers it without a
   key. The device restarts every 15 minutes when nothing is connected to it; this app keeps it connected.
2. **Web server** (HTTP, usually port 80), if the native API refuses.

Everything stays on your own network. If you have adopted your GDO blaQ in ESPHome
(for example in Home Assistant), its firmware has an encryption key: copy it from there into the device settings in
Homey.

## Adding it to Homey

Add a device, choose **GDO blaQ**, then either let Homey find it or enter its IP address. Use the IP address when
Homey and the GDO blaQ are on different networks (VLANs): mDNS discovery does not cross them, and TCP 6053 (and 80)
must be allowed from Homey to the device.

## Development

`npm ci`, then `npm test`. `homey app run` installs a test copy on your Homey.

## Licence

GPL-3.0, see [LICENSE](LICENSE).

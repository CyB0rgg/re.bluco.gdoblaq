'use strict';

/**
 * Entity ID compatibility between ESPHome web server generations.
 *
 * Older firmware (ESPHome < 2025.x) identifies entities by object id:
 *   SSE event id  `cover-garage_door`
 *   REST path     `/cover/garage_door/open`
 *
 * Newer firmware (e.g. GDO blaQ 1.7.0 on ESPHome 2026.11) identifies them by
 * the entity's friendly name and returns 404 for the object-id paths:
 *   SSE event id  `cover/Garage Door`
 *   REST path     `/cover/Garage%20Door/open`
 *
 * The rest of the app keeps using the object-id form. Incoming new-style ids are
 * converted to it, and outgoing paths are translated to the name form when the
 * entity name is known (learned from the device's own events, or from the table
 * of known GDO blaQ entity names below).
 */

/**
 * ESPHome's object id rule: lower-case the name, spaces become underscores and
 * any character outside [a-z0-9_-] becomes an underscore.
 * e.g. "Security+ protocol" -> "security__protocol", "WiFi Signal %" -> "wifi_signal__".
 */
export function objectIdFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ /g, '_')
    .replace(/[^a-z0-9_-]/g, '_');
}

/** `cover/Garage Door` -> `cover-garage_door`; old-style ids are returned unchanged. */
export function normalizeEventId(id: string): string {
  const slash = id.indexOf('/');
  if (slash <= 0) {
    return id;
  }
  const domain = id.slice(0, slash);
  const name = id.slice(slash + 1);
  return `${domain}-${objectIdFromName(name)}`;
}

/**
 * Friendly names of the GDO blaQ entities, keyed by `domain/object_id`, so the
 * name-based URL can be used before the device has sent its first state event.
 */
const KNOWN_NAMES: Record<string, string> = {
  'cover/garage_door': 'Garage Door',
  'light/garage_light': 'Garage Light',
  'lock/lock': 'Lock',
  'binary_sensor/motion': 'Motion',
  'binary_sensor/synced': 'Synced',
  'binary_sensor/obstruction': 'Obstruction',
  'binary_sensor/motor': 'Motor',
  'binary_sensor/wall_button': 'Wall Button',
  'sensor/garage_openings': 'Garage Openings',
  'sensor/wifi_signal': 'WiFi Signal',
  'sensor/wifi_signal_rssi': 'WiFi Signal',
  'sensor/wifi_signal__': 'WiFi Signal %',
  'sensor/uptime': 'Uptime',
  'select/security__protocol': 'Security+ protocol',
  'switch/learn': 'Learn',
  'switch/toggle_only': 'Toggle Only',
  'text_sensor/device_id': 'Device ID',
  'text_sensor/ip_address': 'IP Address',
  'button/pre-close_warning': 'Pre-close Warning',
  'button/play_sound': 'Play sound',
  'button/restart': 'Restart',
  'button/factory_reset': 'Factory Reset',
  'button/re-sync': 'Re-sync',
  'button/reset_door_timings': 'Reset door timings',
};

export class EntityNameRegistry {

  private readonly learned = new Map<string, string>();

  /** Records the friendly name from a new-style event id such as `cover/Garage Door`. */
  public learn(id: string): void {
    const slash = id.indexOf('/');
    if (slash <= 0) {
      return;
    }
    const domain = id.slice(0, slash);
    const name = id.slice(slash + 1);
    this.learned.set(`${domain}/${objectIdFromName(name)}`, name);
  }

  /**
   * Translates an object-id path (`/cover/garage_door/open`) to the name form
   * (`/cover/Garage%20Door/open`). Returns null when the entity name is unknown.
   */
  public toNamePath(path: string): string | null {
    const match = /^\/([a-z_]+)\/([^/?]+)(\/[^?]*)?$/.exec(path);
    if (!match) {
      return null;
    }
    const [, domain, objectId, action = ''] = match;
    const key = `${domain}/${objectId}`;
    const name = this.learned.get(key) ?? KNOWN_NAMES[key];
    if (!name) {
      return null;
    }
    return `/${domain}/${encodeURIComponent(name)}${action}`;
  }

}

export default EntityNameRegistry;

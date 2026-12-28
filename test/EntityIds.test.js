'use strict';

// Run: npm test  (compiles with tsc, then runs node --test on the built output)
const test = require('node:test');
const assert = require('node:assert/strict');
const { objectIdFromName, normalizeEventId, EntityNameRegistry } = require('../.homeybuild/lib/Konnected/EntityIds');

test('objectIdFromName follows the ESPHome object id rule', () => {
  assert.equal(objectIdFromName('Garage Door'), 'garage_door');
  assert.equal(objectIdFromName('Security+ protocol'), 'security__protocol');
  assert.equal(objectIdFromName('WiFi Signal %'), 'wifi_signal__');
  assert.equal(objectIdFromName('Pre-close Warning'), 'pre-close_warning');
  assert.equal(objectIdFromName('Re-sync'), 're-sync');
  assert.equal(objectIdFromName('Device ID'), 'device_id');
});

test('normalizeEventId maps name-based ids to the DeviceEvents form', () => {
  assert.equal(normalizeEventId('cover/Garage Door'), 'cover-garage_door');
  assert.equal(normalizeEventId('binary_sensor/Synced'), 'binary_sensor-synced');
  assert.equal(normalizeEventId('select/Security+ protocol'), 'select-security__protocol');
  assert.equal(normalizeEventId('sensor/WiFi Signal %'), 'sensor-wifi_signal__');
  assert.equal(normalizeEventId('lock/Lock'), 'lock-lock');
});

test('normalizeEventId leaves old object-id ids unchanged', () => {
  assert.equal(normalizeEventId('cover-garage_door'), 'cover-garage_door');
  assert.equal(normalizeEventId('sensor-wifi_signal__'), 'sensor-wifi_signal__');
});

test('toNamePath uses the known GDO blaQ names before any event arrives', () => {
  const r = new EntityNameRegistry();
  assert.equal(r.toNamePath('/cover/garage_door/open'), '/cover/Garage%20Door/open');
  assert.equal(r.toNamePath('/cover/garage_door'), '/cover/Garage%20Door');
  assert.equal(r.toNamePath('/select/security__protocol/set'), '/select/Security%2B%20protocol/set');
  assert.equal(r.toNamePath('/sensor/wifi_signal__'), '/sensor/WiFi%20Signal%20%25');
  assert.equal(r.toNamePath('/button/pre-close_warning/press'), '/button/Pre-close%20Warning/press');
});

test('toNamePath prefers names learned from the device', () => {
  const r = new EntityNameRegistry();
  r.learn('cover/Garage door');
  assert.equal(r.toNamePath('/cover/garage_door/close'), '/cover/Garage%20door/close');
});

test('toNamePath returns null for unknown entities and non-entity paths', () => {
  const r = new EntityNameRegistry();
  assert.equal(r.toNamePath('/number/opening_duration'), null);
  assert.equal(r.toNamePath('/events'), null);
});

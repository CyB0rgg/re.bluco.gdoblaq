'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class FakeDevice {
  constructor() {
    this.listeners = {};
    this.homey = { app: { locale: { DEVICE: {} } }, __: (key) => key };
  }
  log() {}
  registerCapabilityListener(capability, listener) { this.listeners[capability] = listener; }
}
const load = Module._load;
Module._load = function patched(name, ...rest) {
  return name === 'homey' ? { __esModule: true, default: { Device: FakeDevice, App: class {}, Driver: class {} } } : load.call(this, name, ...rest);
};
const BlaqDevice = require('../.homeybuild/drivers/blaq/device');
Module._load = load;
const { RepeatFilter } = require('../.homeybuild/lib/Konnected/RepeatFilter');

/** A blaQ device with a clock the test controls, recording what is sent to the door. */
const setup = () => {
  const sent = [];
  const clock = { ms: 0 };
  const device = new BlaqDevice();
  device.doorCommands = new RepeatFilter(2000, () => clock.ms);
  device.api = {
    on() {},
    async openGarageDoor() { sent.push('open'); },
    async closeGarageDoor() { sent.push('close'); },
    async setGarageDoorPosition(position) { sent.push(position); },
  };
  device.registerGarageDoorSync();
  return { device, sent, clock, set: (capability, value) => device.listeners[capability](value) };
};

test('one tap that sets every door capability opens the door once', async () => {
  const { sent, set } = setup();
  await Promise.all([
    set('garagedoor_closed', false), set('onoff', true), set('windowcoverings_set', 1), set('garagedoor_closed', false),
  ]);
  assert.deepEqual(sent, ['open']);
});

test('one tap that sets every door capability closes the door once', async () => {
  const { sent, clock, set } = setup();
  await set('windowcoverings_set', 0);
  clock.ms = 900;
  await set('garagedoor_closed', true);
  await set('onoff', false);
  assert.deepEqual(sent, [0]);
});

test('a change of direction or position always goes through', async () => {
  const { sent, set } = setup();
  await set('onoff', true);
  await set('onoff', false);
  await set('onoff', true);
  await set('windowcoverings_set', 0.5);
  assert.deepEqual(sent, ['open', 'close', 'open', 0.5]);
});

test('the same command works again after the repeat window', async () => {
  const { sent, clock, set } = setup();
  await set('garagedoor_closed', false);
  clock.ms = 1999;
  await set('garagedoor_closed', false);
  clock.ms = 2000;
  await set('garagedoor_closed', false);
  assert.deepEqual(sent, ['open', 'open']);
});

test('a command that failed can be tried again right away', async () => {
  const { device, sent, set } = setup();
  const open = device.api.openGarageDoor;
  device.api.openGarageDoor = async () => { throw new Error('not connected'); };
  await assert.rejects(set('onoff', true), /not connected/);
  device.api.openGarageDoor = open;
  await set('onoff', true);
  assert.deepEqual(sent, ['open']);
});

test('when the command fails, the repeats of that tap fail too', async () => {
  const { device, set } = setup();
  device.api.openGarageDoor = async () => { throw new Error('not connected'); };
  const results = await Promise.allSettled([set('garagedoor_closed', false), set('onoff', true), set('windowcoverings_set', 1)]);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected', 'rejected']);
});

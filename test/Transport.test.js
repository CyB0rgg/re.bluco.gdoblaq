'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Just enough of the Homey SDK to run a device.
class FakeDevice {
  constructor() {
    this.settings = {};
    this.states = [];
    this.timers = [];
    this.homey = {
      app: { locale: { UNAUTHORISED: 'unauthorised', DEVICE: {} } },
      __: (key) => key,
      setTimeout: (fn, ms) => { const t = { fn, ms }; this.timers.push(t); return t; },
      clearTimeout: (t) => { this.timers = this.timers.filter((x) => x !== t); },
    };
    this.error = () => undefined;
  }
  log() {}
  getSetting(k) { return this.settings[k]; }
  getData() { return { id: 'aa', address: '192.0.2.1', port: 80 }; }
  async setAvailable() { this.states.push('available'); }
  async setUnavailable(reason) { this.states.push(`unavailable: ${reason}`); }
}
const load = Module._load;
Module._load = function patched(name, ...rest) {
  return name === 'homey' ? { __esModule: true, default: { Device: FakeDevice, App: class {}, Driver: class {} } } : load.call(this, name, ...rest);
};
const { KonnectedDevice } = require('../.homeybuild/drivers/KonnectedDevice');
const { Api, NativeApi } = require('../.homeybuild/lib/Konnected');
Module._load = load;

const fakeApi = (name, works, log) => {
  const api = new Api();
  api.connect = async () => { log.push(name); if (!works) throw new Error(`${name} refused`); api.up = true; };
  Object.defineProperty(api, 'connected', { get: () => Boolean(api.up) });
  api.disconnect = () => { api.up = false; };
  return api;
};
const device = (apis) => { const d = new KonnectedDevice(); d.createApis = () => apis; return d; };

test('no key: native API first, then the web server; with a key: only the native API', () => {
  const d = new KonnectedDevice();
  assert.deepEqual(d.createApis().map((a) => a instanceof NativeApi), [true, false]);
  d.settings.api_encryption_key = 'x';
  assert.deepEqual(d.createApis().map((a) => a instanceof NativeApi), [true]);
});

test('uses the web server when the native API refuses, and keeps the event bindings', async () => {
  const log = [];
  const web = fakeApi('web', true, log);
  const d = device([fakeApi('native', false, log), web]);
  let light;
  d.bindApi(() => d.api.on('light_state_probe', (v) => { light = v; }));
  await d.connect();
  assert.deepEqual(log, ['native', 'web']);
  assert.equal(d.api, web);
  web.emit('light_state_probe', true);
  assert.equal(light, true);
  assert.equal(d.states.at(-1), 'available');
});

test('nothing answers: unavailable with a readable reason, and tries again until it works', async () => {
  const log = [];
  const apis = [fakeApi('native', false, log), fakeApi('web', false, log)];
  const d = device(apis);
  await assert.rejects(d.connect());
  assert.equal(d.states.at(-1), 'unavailable: device.unreachable');
  assert.equal(d.timers.length, 1);
  d.createApis = () => [fakeApi('native', true, log)];
  d.timers.shift().fn();
  await new Promise((r) => { setImmediate(r); });
  assert.equal(d.states.at(-1), 'available');
  assert.equal(d.timers.length, 0);
});

test('a lost connection shows after a minute, a short one does not', async () => {
  const api = fakeApi('native', true, []);
  const d = device([api]);
  d.watchConnection();
  await d.connect();
  api.up = false; api.emit('disconnected');
  assert.equal(d.states.at(-1), 'available');
  api.up = true; api.emit('connected');
  assert.equal(d.timers.length, 0);
  api.up = false; api.emit('disconnected');
  d.timers.shift().fn();
  assert.equal(d.states.at(-1), 'unavailable: device.unreachable');
  api.up = true; api.emit('connected');
  assert.equal(d.states.at(-1), 'available');
});

test('connects to the known address when discovery stays silent after a start', async () => {
  const log = [];
  const d = device([fakeApi('native', true, log)]);
  d.connectWithoutDiscovery();
  assert.equal(d.timers.length, 1);
  await d.timers[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ['native']);
  assert.deepEqual(d.states, ['available']);
});

test('leaves a connection made by discovery alone', async () => {
  const log = [];
  const d = device([fakeApi('native', true, log)]);
  d.connectWithoutDiscovery();
  await d.connect();
  await d.timers[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ['native']);
});

/** Like the real native transport: dropped halfway, its connect only fails later, on its timeout. */
const slowNative = (log) => {
  const api = fakeApi('native', true, log);
  api.connect = () => new Promise((resolve, reject) => {
    log.push('native');
    api.finish = () => { if (!api.dropped) { api.up = true; resolve(); } };
    api.expire = () => { if (!api.up) reject(new Error('No answer')); };
  });
  api.disconnect = () => { api.dropped = true; api.up = false; };
  return api;
};
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

test('seen twice while connecting: one attempt, and it stays on the native API', async () => {
  const log = [];
  const natives = [];
  const d = device([]);
  d.createApis = () => {
    const native = slowNative(log);
    natives.push(native);
    return [native, fakeApi('web', true, log)];
  };
  const both = [d.connect(), d.connect()];
  await settle();
  natives.forEach((api) => api.finish());
  await settle();
  natives.forEach((api) => api.expire());
  await Promise.all(both);
  assert.equal(natives.includes(d.api), true, `ended on the fallback: ${log}`);
  assert.equal(d.api.connected, true);
  assert.deepEqual(log, ['native']);
});

test('goes back from the web server to the native API once that answers', async () => {
  const log = [];
  let nativeWorks = false;
  const d = device([]);
  d.createApis = () => [fakeApi('native', nativeWorks, log), fakeApi('web', true, log)];
  await d.connect();
  const web = d.api;
  assert.equal(d.timers.length, 1);

  await d.timers.shift().fn();
  assert.equal(d.api, web, 'the fallback stays while the native API refuses');
  assert.equal(web.connected, true);
  assert.equal(d.timers.length, 1);

  nativeWorks = true;
  await d.timers.shift().fn();
  assert.notEqual(d.api, web);
  assert.equal(d.api.connected, true);
  assert.equal(web.connected, false);
  assert.equal(log.at(-1), 'native');
  assert.equal(d.timers.length, 0);
});

test('changed settings get an attempt of their own, after the running one', async () => {
  const log = [];
  const natives = [];
  const d = device([]);
  d.createApis = () => { const native = slowNative(log); natives.push(native); return [native]; };
  const first = d.connect();
  await settle();
  d.settings.api_encryption_key = 'new';
  const second = d.connect();
  await settle();
  assert.equal(natives.length, 1);
  natives[0].finish();
  await first;
  await settle();
  assert.equal(natives.length, 2);
  natives[1].finish();
  await second;
  assert.equal(d.api, natives[1]);
  assert.equal(d.api.connected, true);
});

test('keeps looking for the native API when the device was away at the moment of a retry', async () => {
  const log = [];
  let nativeWorks = false;
  const d = device([]);
  d.createApis = () => [fakeApi('native', nativeWorks, log), fakeApi('web', true, log)];
  await d.connect();
  const web = d.api;
  web.up = false; // power cut
  await d.timers.shift().fn();
  assert.equal(d.timers.length, 1);
  web.up = true; // the event source came back by itself
  nativeWorks = true;
  await d.timers.shift().fn();
  assert.notEqual(d.api, web);
  assert.equal(d.api.connected, true);
});

test('the known address does not replace an attempt discovery already started', async () => {
  const log = [];
  const native = slowNative(log);
  const d = device([]);
  d.createApis = () => [native];
  d.connectWithoutDiscovery();
  const found = d.connect({ id: 'aa', address: '192.0.2.2', port: 80 });
  await settle();
  await d.timers[0].fn();
  native.finish();
  await found;
  await settle();
  assert.deepEqual(log, ['native']);
  assert.equal(d.api.connected, true);
});

test('the device is lost right after a good probe: unavailable, and tried again', async () => {
  const log = [];
  let round = 0;
  const d = device([]);
  d.createApis = () => { round++; return [fakeApi('native', round === 2, log), fakeApi('web', round === 1, log)]; };
  await d.connect();
  await d.timers.shift().fn();
  await settle();
  assert.equal(d.states.at(-1), 'unavailable: device.unreachable');
  assert.equal(d.timers.length, 1);
});

test('a device deleted while connecting stays gone', async () => {
  const log = [];
  const native = slowNative(log);
  const d = device([]);
  d.createApis = () => [native];
  const attempt = d.connect().catch(() => undefined);
  await settle();
  await d.onDeleted();
  native.expire();
  await attempt;
  assert.equal(d.timers.length, 0);
  await d.connect().catch(() => undefined);
  assert.deepEqual(log, ['native']);
});

test('another opener at our address is let go, our own is kept', async () => {
  const log = [];
  const api = fakeApi('native', true, log);
  const d = device([api]);
  d.getData = () => ({ id: '64e833685d90', address: '192.0.2.1', port: 80 });
  d.checkIdentity();
  await d.connect();
  api.emit('device_id', '64:E8:33:68:5D:90');
  await settle();
  assert.equal(d.api.connected, true);
  api.emit('device_id', '64e833685d91');
  await settle();
  assert.equal(d.api.connected, false);
  assert.equal(d.states.at(-1), 'unavailable: device.unreachable');
  assert.equal(d.timers.length, 1);
});

test('the web server connection fails, not hangs, when something else answers', async () => {
  const server = require('node:http').createServer((_q, s) => { s.writeHead(404); s.end(); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const api = new Api();
  api.on('error', () => undefined);
  const result = await Promise.race([
    api.connect({ ipAddress: '127.0.0.1', port: server.address().port }).then(() => 'connected', () => 'failed'),
    new Promise((r) => { setTimeout(r, 3000, 'hangs').unref(); }),
  ]);
  api.disconnect();
  server.close();
  assert.equal(result, 'failed');
});

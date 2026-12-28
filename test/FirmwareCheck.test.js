'use strict';

// Run: npm test  (compiles with tsc, then runs node --test on the built output)
const test = require('node:test');
const assert = require('node:assert/strict');
const { modelOf, compareVersions, latestFor, updateFor } = require('../.homeybuild/lib/Konnected/FirmwareCheck');

const asset = (name) => ({ name, browser_download_url: `https://example.invalid/${name}` });
const RELEASES = [
  {
    tag_name: '2026.12.0', prerelease: false, html_url: 'https://example.invalid/r/2026.12.0',
    assets: [
      asset('konnected-esphome-garage-door-GDOv1-S-1.2.6.ota.bin'),
      asset('konnected-esphome-garage-door-GDOv2-Q-1.7.1.bin'),
      asset('konnected-esphome-garage-door-GDOv2-Q-1.7.1.ota.bin'),
      asset('konnected-esphome-selftest-GDOv2-Q-1.1.1.ota.bin'),
    ],
  },
  {
    tag_name: '2027.1.0-beta', prerelease: true, html_url: 'https://example.invalid/r/beta',
    assets: [asset('konnected-esphome-garage-door-GDOv2-Q-1.8.0.ota.bin')],
  },
  {
    tag_name: '2026.10.1', prerelease: false, html_url: 'https://example.invalid/r/2026.10.1',
    assets: [asset('konnected-esphome-garage-door-GDOv2-Q-1.7.0.ota.bin')],
  },
];

test('modelOf turns the ESPHome project name into the release asset model', () => {
  assert.equal(modelOf('konnected.garage-door-gdov2-q'), 'garage-door-gdov2-q');
  assert.equal(modelOf('Konnected.Garage-Door-GDOv2-S'), 'garage-door-gdov2-s');
  assert.equal(modelOf(''), null);
  assert.equal(modelOf('esphome.something'), null);
});

test('compareVersions orders dotted versions numerically', () => {
  assert.equal(compareVersions('1.7.1', '1.7.0'), 1);
  assert.equal(compareVersions('1.7.1', '1.7.1'), 0);
  assert.equal(compareVersions('1.7.1', '1.10.0'), -1);
  assert.equal(compareVersions('1.7', '1.7.0'), 0);
});

test('latestFor picks the newest stable build of the same model, never selftest or prereleases', () => {
  const latest = latestFor(RELEASES, 'konnected.garage-door-gdov2-q');
  assert.equal(latest.version, '1.7.1');
  assert.equal(latest.release, '2026.12.0');
  assert.match(latest.url, /GDOv2-Q-1\.7\.1\.ota\.bin$/);
  assert.equal(latestFor(RELEASES, 'konnected.garage-door-gdov2-s'), null);
});

test('updateFor reports an update only when the release is newer than the device', () => {
  assert.equal(updateFor(RELEASES, 'konnected.garage-door-gdov2-q', '1.7.1'), null);
  assert.equal(updateFor(RELEASES, 'konnected.garage-door-gdov2-q', '1.7.2'), null);
  const u = updateFor(RELEASES, 'konnected.garage-door-gdov2-q', '1.6.3');
  assert.equal(u.version, '1.7.1');
  assert.equal(updateFor(RELEASES, 'konnected.garage-door-gdov2-q', ''), null);
});

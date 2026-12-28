'use strict';

/**
 * Compares the firmware a GDO blaQ reports with Konnected's published builds.
 *
 * The device reports its ESPHome project name and version (e.g. `konnected.garage-door-gdov2-q`,
 * `1.7.1`). Konnected publishes each build as a release asset named
 * `konnected-esphome-<model>-<version>.ota.bin`, e.g. `konnected-esphome-garage-door-GDOv2-Q-1.7.1.ota.bin`.
 */

export const RELEASES_URL = 'https://api.github.com/repos/konnected-io/konnected-esphome/releases?per_page=10';

export interface ReleaseAsset { name: string; browser_download_url: string }
export interface Release { tag_name: string; prerelease: boolean; html_url: string; assets: ReleaseAsset[] }
export interface Firmware { version: string; release: string; url: string; page: string }

const ASSET = /^konnected-esphome-(.+)-(\d+(?:\.\d+)*)\.ota\.bin$/i;

/** `konnected.garage-door-gdov2-q` -> `garage-door-gdov2-q`; null for anything that is not a Konnected project. */
export function modelOf(projectName: string): string | null {
  const m = /^konnected\.(.+)$/i.exec(String(projectName || '').trim());
  return m ? m[1].toLowerCase() : null;
}

/** Numeric comparison of dotted versions: 1 when a is newer, -1 when older, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** Newest stable build for the device's model across the given releases, or null if none. */
export function latestFor(releases: Release[], projectName: string): Firmware | null {
  const model = modelOf(projectName);
  if (!model) return null;
  let best: Firmware | null = null;
  for (const release of releases) {
    if (release.prerelease) continue;
    for (const asset of release.assets || []) {
      const m = ASSET.exec(asset.name);
      if (!m || m[1].toLowerCase() !== model) continue;
      if (!best || compareVersions(m[2], best.version) > 0) {
        best = { version: m[2], release: release.tag_name, url: asset.browser_download_url, page: release.html_url };
      }
    }
  }
  return best;
}

/** The newer build when one exists, otherwise null (also null when the device version is unknown). */
export function updateFor(releases: Release[], projectName: string, deviceVersion: string): Firmware | null {
  if (!deviceVersion) return null;
  const latest = latestFor(releases, projectName);
  return latest && compareVersions(latest.version, deviceVersion) > 0 ? latest : null;
}

/** Fetches Konnected's recent releases from GitHub. */
export async function fetchReleases(): Promise<Release[]> {
  const res = await fetch(RELEASES_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'homey-gdo-blaq' } });
  if (!res.ok) throw new Error(`GitHub releases: HTTP ${res.status}`);
  return (await res.json()) as Release[];
}

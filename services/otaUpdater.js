/**
 * @file services/otaUpdater.js
 * In-app Live OTA Bundle Updater via GitHub Releases (batus80ef-ctrl/Atmos-weather):
 * - Checks releases/latest -> ota-update.json
 * - Downloads ota-dist.zip, decompresses via fflate, writes to Capacitor Directory.Data/ota-dist/
 * - Persists buildNumber so MainActivity.java switches bridge.setServerBasePath seamlessly on next boot
 */

import { unzipSync } from 'fflate';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';

const RELEASES_LATEST_API = 'https://api.github.com/repos/batus80ef-ctrl/Atmos-weather/releases/latest';
const OTA_BUILD_KEY = 'atmos_ota_build_number';

function uint8ToBase64(u8) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function getCurrentBuildNumber() {
  const stored = Number(localStorage.getItem(OTA_BUILD_KEY));
  const baked = Number(window.__ATMOS_BUILD__?.buildNumber || 1);
  return Math.max(Number.isFinite(stored) ? stored : 0, Number.isFinite(baked) ? baked : 1);
}

export async function checkForOTAUpdate() {
  try {
    const res = await fetch(RELEASES_LATEST_API, {
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
    const release = await res.json();
    const assets = Array.isArray(release.assets) ? release.assets : [];

    const metaAsset = assets.find((a) => a.name === 'ota-update.json');
    const zipAsset = assets.find((a) => a.name === 'ota-dist.zip');
    if (!metaAsset || !zipAsset) {
      return { available: false, reason: 'No OTA assets yet' };
    }

    const metaRes = await fetch(metaAsset.browser_download_url, { cache: 'no-store' });
    if (!metaRes.ok) return { available: false, reason: 'ota-update.json unreachable' };
    const meta = await metaRes.json();

    const curBuild = getCurrentBuildNumber();
    const nextBuild = Number(meta.buildNumber || 0);
    if (nextBuild > curBuild) {
      return {
        available: true,
        currentBuild: curBuild,
        nextBuild,
        version: meta.version || `1.0.${nextBuild}`,
        zipUrl: zipAsset.browser_download_url,
        notes: meta.notes || release.name || ''
      };
    }

    return { available: false, currentBuild: curBuild, latestBuild: nextBuild, upToDate: true };
  } catch (err) {
    return { available: false, reason: err?.message || 'Offline' };
  }
}

export async function applyOTAUpdate(updateInfo, onProgress = null) {
  if (!updateInfo?.zipUrl) throw new Error('Missing OTA zipUrl');
  if (onProgress) onProgress('İndiriliyor...', 15);

  const res = await fetch(updateInfo.zipUrl, { cache: 'no-store' });
  if (!res.ok) throw new Error(`ZIP indirilemedi (HTTP ${res.status})`);
  const arrBuf = await res.arrayBuffer();

  if (onProgress) onProgress('Paket açılıyor (fflate)...', 45);
  const unzipped = unzipSync(new Uint8Array(arrBuf));
  const entries = Object.entries(unzipped).filter(([name]) => name && !name.endsWith('/'));
  if (!entries.length) throw new Error('Boş OTA arşivi');

  if (Capacitor.isNativePlatform()) {
    let done = 0;
    for (const [rawPath, bytes] of entries) {
      // Strip optional leading "dist/" prefix inside zip if present
      const cleanRel = rawPath.replace(/^dist\//, '').replace(/^\/+/, '');
      if (!cleanRel || cleanRel.includes('..')) continue;
      await Filesystem.writeFile({
        path: `ota-dist/${cleanRel}`,
        data: uint8ToBase64(bytes),
        directory: Directory.Data,
        recursive: true
      });
      done++;
      if (onProgress) {
        onProgress(`Yazılıyor (${done}/${entries.length})...`, Math.round(45 + (done / entries.length) * 50));
      }
    }
  }

  localStorage.setItem(OTA_BUILD_KEY, String(updateInfo.nextBuild));
  if (onProgress) onProgress('Tamamlandı, yeniden başlatılıyor...', 100);
  setTimeout(() => window.location.reload(), 450);
}

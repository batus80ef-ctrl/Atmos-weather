/**
 * @file services/otaUpdater.js
 * In-app Live OTA Bundle Updater via GitHub Releases (batus80ef-ctrl/Atmos-weather):
 * - Cache-busted (?t=Date.now()) ota-update.json check against APP_BUILD_NUMBER
 * - Native Android HttpURLConnection bypasses GitHub CDN CORS & automatically extracts via fflate
 * - Strips any leading "dist/" prefix so index.html always sits directly in Directory.Data/ota-dist/
 * - Switches Bridge.setServerBasePath and reloads cleanly
 */

import { unzipSync } from 'fflate';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';

const REPO_BASE = 'https://github.com/batus80ef-ctrl/Atmos-weather/releases/latest/download';
const RELEASES_LATEST_API = 'https://api.github.com/repos/batus80ef-ctrl/Atmos-weather/releases/latest';
const OTA_BUILD_KEY = 'atmos_ota_build_number';

export const APP_BUILD_NUMBER = Number(window.__ATMOS_BUILD__?.buildNumber || 1);
let lastRemoteOtaMeta = null;

export function getLastRemoteOtaMeta() {
  return lastRemoteOtaMeta;
}

function uint8ToBase64(u8) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function getCurrentBuildNumber() {
  const stored = Number(localStorage.getItem(OTA_BUILD_KEY));
  return Math.max(Number.isFinite(stored) ? stored : 0, Number.isFinite(APP_BUILD_NUMBER) ? APP_BUILD_NUMBER : 1);
}

export function getCurrentVersionString() {
  const curBuild = getCurrentBuildNumber();
  if (window.__ATMOS_BUILD__?.version && Number(window.__ATMOS_BUILD__?.buildNumber) >= curBuild) {
    return String(window.__ATMOS_BUILD__.version);
  }
  return `1.0.${curBuild}`;
}

export async function checkForOTAUpdate() {
  const bust = Date.now();
  const bridge = typeof window !== 'undefined' ? window.AndroidNativeBridge : null;

  try {
    let meta = null;
    let zipUrl = `${REPO_BASE}/ota-dist.zip?t=${bust}`;

    // 1. Direct cache-busted release asset fetch via native bridge (bypasses CDN CORS on Android WebView)
    if (bridge && typeof bridge.fetchTextNative === 'function') {
      const rawJson = bridge.fetchTextNative(`${REPO_BASE}/ota-update.json?t=${bust}`);
      if (rawJson && rawJson.trim().startsWith('{')) {
        meta = JSON.parse(rawJson);
      }
    }

    // 2. Web / fallback check via GitHub Releases API (6000ms AbortController)
    if (!meta) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(`${RELEASES_LATEST_API}?t=${bust}`, {
          headers: { Accept: 'application/vnd.github+json' },
          cache: 'no-store',
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
        const release = await res.json();
        const assets = Array.isArray(release.assets) ? release.assets : [];

        const metaAsset = assets.find((a) => a.name === 'ota-update.json');
        const zipAsset = assets.find((a) => a.name === 'ota-dist.zip');
        if (!metaAsset || !zipAsset) {
          return { available: false, reason: 'No OTA assets yet' };
        }
        zipUrl = `${zipAsset.browser_download_url}?t=${bust}`;

        if (bridge && typeof bridge.fetchTextNative === 'function') {
          const txt = bridge.fetchTextNative(`${metaAsset.browser_download_url}?t=${bust}`);
          if (txt) meta = JSON.parse(txt);
        } else {
          const metaRes = await fetch(`${metaAsset.browser_download_url}?t=${bust}`, {
            cache: 'no-store',
            signal: controller.signal
          });
          if (metaRes.ok) meta = await metaRes.json();
        }
      } catch (err) {
        clearTimeout(timer);
        return { available: false, reason: err?.message || 'Offline' };
      }
    }

    if (!meta || !Number.isFinite(Number(meta.buildNumber))) {
      return { available: false, reason: 'Invalid ota-update.json' };
    }

    const curBuild = getCurrentBuildNumber();
    const nextBuild = Number(meta.buildNumber);
    lastRemoteOtaMeta = {
      buildNumber: nextBuild,
      version: meta.version || `1.0.${nextBuild}`
    };
    if (nextBuild > curBuild) {
      return {
        available: true,
        currentBuild: curBuild,
        nextBuild,
        version: meta.version || `1.0.${nextBuild}`,
        zipUrl,
        notes: meta.notes || ''
      };
    }

    return {
      available: false,
      currentBuild: curBuild,
      latestBuild: nextBuild,
      remoteVersion: meta.version || `1.0.${nextBuild}`,
      upToDate: true
    };
  } catch (err) {
    return { available: false, reason: err?.message || 'Offline' };
  }
}

export async function applyOTAUpdate(updateInfo, onProgress = null) {
  if (!updateInfo?.zipUrl) throw new Error('Missing OTA zipUrl');
  if (onProgress) onProgress('İndiriliyor...', 15);

  const bust = Date.now();
  const targetUrl = updateInfo.zipUrl.includes('?t=')
    ? updateInfo.zipUrl
    : `${updateInfo.zipUrl}${updateInfo.zipUrl.includes('?') ? '&' : '?'}t=${bust}`;

  let zipBytes = null;
  const bridge = typeof window !== 'undefined' ? window.AndroidNativeBridge : null;

  if (bridge && typeof bridge.downloadBinaryBase64 === 'function') {
    const b64 = bridge.downloadBinaryBase64(targetUrl);
    if (b64 && b64.length > 100) {
      zipBytes = base64ToUint8(b64);
    }
  }

  if (!zipBytes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(targetUrl, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`ZIP indirilemedi (HTTP ${res.status})`);
    zipBytes = new Uint8Array(await res.arrayBuffer());
  }

  if (onProgress) onProgress('Paket açılıyor (fflate)...', 45);
  const unzipped = unzipSync(zipBytes);
  const entries = Object.entries(unzipped).filter(([name]) => name && !name.endsWith('/'));
  if (!entries.length) throw new Error('Boş OTA arşivi');

  if (Capacitor.isNativePlatform()) {
    let done = 0;
    for (const [rawPath, bytes] of entries) {
      // Guarantee leading "./" or "dist/" prefix is stripped so files sit directly in Directory.Data/ota-dist/
      const cleanRel = rawPath
        .replace(/^(?:\.?\/)+/, '')
        .replace(/^dist\//i, '')
        .replace(/^\/+/, '');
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

  setTimeout(() => {
    if (bridge && typeof bridge.activateOtaAndReload === 'function' && bridge.activateOtaAndReload()) {
      return;
    }
    window.location.reload();
  }, 450);
}

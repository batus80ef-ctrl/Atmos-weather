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
  let nativeCode = 0;
  try {
    const bridge = typeof window !== 'undefined' ? window.AndroidNativeBridge : null;
    if (bridge && typeof bridge.getNativeVersionCode === 'function') {
      nativeCode = Number(bridge.getNativeVersionCode() || 0);
    }
  } catch {
    nativeCode = 0;
  }
  const best = Math.max(
    Number.isFinite(stored) ? stored : 0,
    Number.isFinite(APP_BUILD_NUMBER) ? APP_BUILD_NUMBER : 1,
    Number.isFinite(nativeCode) ? nativeCode : 0
  );
  if (nativeCode > 0 && nativeCode > stored) {
    try {
      localStorage.setItem(OTA_BUILD_KEY, String(nativeCode));
    } catch {
      // Ignore quota
    }
  }
  return best;
}

export function getCurrentVersionString() {
  const curBuild = getCurrentBuildNumber();
  if (window.__ATMOS_BUILD__?.version && Number(window.__ATMOS_BUILD__?.buildNumber) >= curBuild) {
    return String(window.__ATMOS_BUILD__.version);
  }
  return `1.0.${curBuild}`;
}

async function computeSha256Hex(u8) {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('WebCrypto SHA-256 kullanılamıyor');
  }
  const digest = await crypto.subtle.digest('SHA-256', u8);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hasZipMagicHeader(u8) {
  return Boolean(
    u8 &&
    u8.length >= 4 &&
    u8[0] === 0x50 &&
    u8[1] === 0x4b &&
    u8[2] === 0x03 &&
    u8[3] === 0x04
  );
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
    const sha256 = typeof meta.sha256 === 'string' ? meta.sha256.trim().toLowerCase() : '';
    lastRemoteOtaMeta = {
      buildNumber: nextBuild,
      version: meta.version || `1.0.${nextBuild}`,
      sha256
    };
    if (nextBuild > curBuild) {
      return {
        available: true,
        currentBuild: curBuild,
        nextBuild,
        version: meta.version || `1.0.${nextBuild}`,
        zipUrl,
        sha256,
        notes: meta.notes || ''
      };
    }

    return {
      available: false,
      currentBuild: curBuild,
      latestBuild: nextBuild,
      remoteVersion: meta.version || `1.0.${nextBuild}`,
      sha256,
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

  if (onProgress) onProgress('Bütünlük doğrulanıyor (ZIP + SHA-256)...', 32);
  if (!hasZipMagicHeader(zipBytes)) {
    throw new Error('Geçersiz ZIP dosya başlığı (0x504B0304 bekleniyor)');
  }

  const expectedSha = typeof updateInfo.sha256 === 'string' ? updateInfo.sha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
    throw new Error('ota-update.json içinde geçerli SHA-256 özeti eksik — güvenlik iptali');
  }
  const actualSha = await computeSha256Hex(zipBytes);
  if (actualSha !== expectedSha) {
    throw new Error('SHA-256 bütünlük doğrulaması başarısız! İndirme iptal edildi.');
  }

  if (onProgress) onProgress('Paket staging klasörüne açılıyor...', 45);
  const unzipped = unzipSync(zipBytes);
  const entries = Object.entries(unzipped).filter(([name]) => name && !name.endsWith('/'));
  if (!entries.length) throw new Error('Boş OTA arşivi');

  if (Capacitor.isNativePlatform()) {
    try {
      await Filesystem.rmdir({ path: 'ota-staging', directory: Directory.Data, recursive: true });
    } catch {
      // No stale staging dir
    }

    let done = 0;
    for (const [rawPath, bytes] of entries) {
      const cleanRel = rawPath
        .replace(/^(?:\.?\/)+/, '')
        .replace(/^dist\//i, '')
        .replace(/^\/+/, '');
      if (!cleanRel || cleanRel.includes('..')) continue;
      await Filesystem.writeFile({
        path: `ota-staging/${cleanRel}`,
        data: uint8ToBase64(bytes),
        directory: Directory.Data,
        recursive: true
      });
      done++;
      if (onProgress) {
        onProgress(`Staging yazılıyor (${done}/${entries.length})...`, Math.round(45 + (done / entries.length) * 40));
      }
    }

    // Verify critical entry files exist and are > 10 KB inside ota-staging before promoting
    if (onProgress) onProgress('Kritik dosyalar doğrulanıyor...', 88);
    let idxStat;
    let bundleStat;
    try {
      idxStat = await Filesystem.stat({ path: 'ota-staging/index.html', directory: Directory.Data });
      bundleStat = await Filesystem.stat({ path: 'ota-staging/app.bundle.js', directory: Directory.Data });
    } catch {
      throw new Error('OTA staging içinde index.html veya app.bundle.js eksik');
    }
    if ((Number(idxStat?.size) || 0) <= 10240 || (Number(bundleStat?.size) || 0) <= 10240) {
      throw new Error('OTA bundle boyut kontrolü (>10 KB) başarısız');
    }

    // Atomic promotion: ota-staging -> ota-dist
    if (onProgress) onProgress('Yükseltme etkinleştiriliyor...', 94);
    try {
      await Filesystem.rmdir({ path: 'ota-dist', directory: Directory.Data, recursive: true });
    } catch {
      // No existing ota-dist
    }
    try {
      await Filesystem.rename({
        from: 'ota-staging',
        to: 'ota-dist',
        directory: Directory.Data
      });
    } catch {
      // Fallback copy if atomic directory rename fails on an older ROM
      for (const [rawPath, bytes] of entries) {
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
      }
      try {
        await Filesystem.rmdir({ path: 'ota-staging', directory: Directory.Data, recursive: true });
      } catch {}
    }

    if (bridge && typeof bridge.markOtaPending === 'function') {
      bridge.markOtaPending();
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

/**
 * @file services/nativeBridge.js
 * Capacitor 9 Android native hardware integration with graceful web fallbacks:
 * - Native GPS (@capacitor/geolocation)
 * - Device hardware Barometer sensor readout (if available on WebView / Sensor API)
 * - Native file share sheet for JSON/CSV reports (@capacitor/filesystem + @capacitor/share)
 * - Hardware Android backButton modal/drawer dismissal (@capacitor/app)
 */

import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Geolocation } from '@capacitor/geolocation';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';

export function isNativeAndroid() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function getNativeOrWebPosition() {
  if (isNativeAndroid()) {
    try {
      await Geolocation.requestPermissions();
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 9000,
        maximumAge: 30000
      });
      if (pos?.coords) {
        return {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        };
      }
    } catch {
      // Fallback to navigator.geolocation below
    }
  }

  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation unavailable'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      (err) => reject(err),
      { timeout: 7000 }
    );
  });
}

export async function exportAndShareNativeOrWeb(filename, mime, content) {
  if (isNativeAndroid()) {
    try {
      await Filesystem.writeFile({
        path: filename,
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        recursive: true
      });
      const uriRes = await Filesystem.getUri({
        path: filename,
        directory: Directory.Cache
      });
      await Share.share({
        title: filename,
        text: `Gemini Atmos Raporu: ${filename}`,
        url: uriRes.uri,
        dialogTitle: 'Meteoroloji Raporunu Paylaş'
      });
      return true;
    } catch (err) {
      console.warn('[NativeBridge] Native share failed, falling back to browser download:', err?.message);
    }
  }

  // Standard browser Blob download fallback
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
  return true;
}

export function registerAndroidBackButton(closeTopOverlayFn) {
  if (!isNativeAndroid()) return;
  try {
    CapApp.addListener('backButton', ({ canGoBack }) => {
      if (typeof closeTopOverlayFn === 'function' && closeTopOverlayFn()) {
        return;
      }
      if (canGoBack) {
        window.history.back();
      } else {
        CapApp.exitApp();
      }
    });
  } catch (err) {
    console.warn('[NativeBridge] backButton listener unavailable:', err?.message);
  }
}

export function initBarometerSensor(onReading) {
  if (typeof window === 'undefined' || !('Barometer' in window)) return null;
  try {
    const sensor = new window.Barometer({ frequency: 1 });
    sensor.addEventListener('reading', () => {
      const p = Number(sensor.pressure);
      if (Number.isFinite(p) && p > 500 && p < 1100 && typeof onReading === 'function') {
        onReading(Number(p.toFixed(1)));
      }
    });
    sensor.addEventListener('error', () => {
      // Sensor permission denied or hardware missing
    });
    sensor.start();
    return sensor;
  } catch {
    return null;
  }
}

export async function hideNativeSplash(fadeOutDuration = 350) {
  if (!isNativeAndroid()) return;
  try {
    await SplashScreen.hide({ fadeOutDuration });
  } catch {
    // Plugin unavailable or already hidden
  }
}

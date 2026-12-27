/**
 * @file services/appState.js
 * Single Source of Truth store for Gemini Atmos active location, unit system, and experience mode.
 * Atomically persists every mutation to localStorage, IndexedDB, and AndroidNativeBridge.syncAppState().
 */

import { idbGetEntry, idbSet } from './idbCache.js';

const STORAGE_KEY = 'atmos_unified_state_v1';

const defaultState = {
  lat: 41.0082,
  lon: 28.9784,
  cityName: 'İstanbul',
  elevation: 39,
  unitSystem: 'C',
  experienceMode: 'standard',
  reducedMotion: 'auto',
  qualityMode: 'auto',
  updatedAt: 0
};

let currentState = loadFromLocalStorage();
const listeners = new Set();

function sanitizeState(raw, fallback = defaultState) {
  const lat = Number(raw?.lat);
  const lon = Number(raw?.lon);
  const elev = Number(raw?.elevation);
  const unit = raw?.unitSystem === 'F' || raw?.unitSystem === 'imperial' ? 'F' : 'C';
  const mode = raw?.experienceMode === 'expert' ? 'expert' : 'standard';
  const reducedMotion = raw?.reducedMotion === 'on' || raw?.reducedMotion === 'off' ? raw.reducedMotion : 'auto';
  const qualityMode = ['auto', 'high', 'balanced', 'performance'].includes(raw?.qualityMode)
    ? raw.qualityMode
    : 'auto';
  const cityName = typeof raw?.cityName === 'string' && raw.cityName.trim()
    ? raw.cityName.trim()
    : fallback.cityName;

  return {
    lat: Number.isFinite(lat) ? lat : fallback.lat,
    lon: Number.isFinite(lon) ? lon : fallback.lon,
    cityName,
    elevation: Number.isFinite(elev) ? Math.round(elev) : fallback.elevation,
    unitSystem: unit,
    experienceMode: mode,
    reducedMotion,
    qualityMode,
    updatedAt: Number(raw?.updatedAt) || Date.now()
  };
}

function loadFromLocalStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return sanitizeState(JSON.parse(raw), defaultState);
    }
  } catch {
    // Ignore storage corruption
  }
  return { ...defaultState };
}

function pushToNativeBridge(snapshot) {
  try {
    const bridge = typeof window !== 'undefined' ? window.AndroidNativeBridge : null;
    if (bridge && typeof bridge.syncAppState === 'function') {
      bridge.syncAppState(JSON.stringify(snapshot));
      return true;
    }
    if (bridge && typeof bridge.syncLocation === 'function') {
      bridge.syncLocation(snapshot.lat, snapshot.lon, snapshot.cityName);
    }
  } catch {
    // Ignore on non-Android browsers
  }
  return false;
}

export function getAppState() {
  return { ...currentState };
}

export function setAppState(partial, { persist = true, notify = true } = {}) {
  currentState = sanitizeState({
    ...currentState,
    ...partial,
    updatedAt: Date.now()
  }, currentState);

  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(currentState));
    } catch {
      // Ignore quota errors
    }
    idbSet(STORAGE_KEY, currentState).catch(() => {});
    pushToNativeBridge(currentState);
  }

  if (notify) {
    const snap = getAppState();
    listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    });
  }
  return getAppState();
}

export async function hydrateAppStateFromIdb() {
  try {
    const lsRaw = localStorage.getItem(STORAGE_KEY);
    if (lsRaw) {
      pushToNativeBridge(currentState);
      return getAppState();
    }
    const idbEntry = await idbGetEntry(STORAGE_KEY);
    if (idbEntry?.data) {
      currentState = sanitizeState(idbEntry.data, defaultState);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(currentState));
      pushToNativeBridge(currentState);
    }
  } catch {
    // Ignore hydration error
  }
  return getAppState();
}

export function subscribeAppState(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

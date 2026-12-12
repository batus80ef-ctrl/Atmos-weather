/**
 * @file services/idbCache.js
 * Persistent IndexedDB key-value offline cache bypassing localStorage 5 MB quota limits
 * for multi-model 500h forecasts, OSRM road geometries, and synoptic radar grids.
 */

const DB_NAME = 'atmos_pro_idb_v1';
const STORE_NAME = 'kv_cache';
let dbPromise = null;

function openDB() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    let settled = false;
    const guard = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 1500);
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        if (!settled) {
          settled = true;
          clearTimeout(guard);
          resolve(req.result);
        }
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(guard);
          resolve(null);
        }
      };
      req.onblocked = () => {
        if (!settled) {
          settled = true;
          clearTimeout(guard);
          resolve(null);
        }
      };
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(guard);
        resolve(null);
      }
    }
  });
  return dbPromise;
}

export async function idbGetEntry(key) {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    let settled = false;
    const guard = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 1500);
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        const entry = req.result;
        if (entry && entry.data) {
          resolve({ ts: Number(entry.ts) || Date.now(), data: entry.data });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(guard);
          resolve(null);
        }
      };
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(guard);
        resolve(null);
      }
    }
  });
}

export async function idbGet(key, ttlMs = 30 * 60 * 1000) {
  const entry = await idbGetEntry(key);
  if (entry && Date.now() - entry.ts < ttlMs) {
    return entry.data;
  }
  return null;
}

export async function idbSet(key, data) {
  const db = await openDB();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ ts: Date.now(), data }, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

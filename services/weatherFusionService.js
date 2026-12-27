/**
 * @file services/weatherFusionService.js
 * v2.0 Hybrid Multi-Source Weather Fusion & Cross-Validation Engine.
 * Combines Open-Meteo (ECMWF IFS, NOAA GFS, DWD ICON + Ensemble + Air Quality)
 * with MET Norway (api.met.no) cross-validation, weighted outlier damping,
 * TTL-controlled caching, 6-hour trend extraction, and user-facing freshness badges.
 */

import { idbGetEntry, idbSet } from './idbCache.js';
import {
  fetchMultiModelWeather,
  fetchMetNoBackupBundle,
  clamp,
  safeNum
} from './weatherService.js';

const METNO_CACHE_TTL_MS = 30 * 60 * 1000;

function formatRelativeAge(tsMs) {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return 'Az önce';
  const diffMin = Math.max(0, Math.round((Date.now() - tsMs) / 60000));
  if (diffMin < 1) return 'Şimdi';
  if (diffMin < 60) return `${diffMin} dk önce`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} sa önce`;
  return `${Math.round(diffHr / 24)} gün önce`;
}

async function fetchMetNoCached(lat, lon, elevationHint = null) {
  const key = `metno_xval_v2_${Number(lat).toFixed(2)}_${Number(lon).toFixed(2)}`;
  const cached = await idbGetEntry(key);
  if (cached?.data && Date.now() - cached.ts < METNO_CACHE_TTL_MS) {
    return { bundle: cached.data, ts: cached.ts, fromCache: true };
  }
  try {
    const bundle = await fetchMetNoBackupBundle(lat, lon, elevationHint);
    const ts = Date.now();
    await idbSet(key, bundle).catch(() => {});
    return { bundle, ts, fromCache: false };
  } catch {
    if (cached?.data) {
      return { bundle: cached.data, ts: cached.ts, fromCache: true, stale: true };
    }
    return null;
  }
}

function alignMetNoSnapshot(metNoBundle, targetIsoTime) {
  if (!metNoBundle?.times?.length || !metNoBundle?.models?.ecmwf) return null;
  const targetMs = Date.parse(targetIsoTime);
  let bestIdx = 0;
  let bestDiff = Infinity;

  for (let i = 0; i < metNoBundle.times.length; i++) {
    const tMs = Date.parse(metNoBundle.times[i] + (metNoBundle.times[i].endsWith('Z') ? '' : 'Z'));
    const diff = Number.isFinite(targetMs) && Number.isFinite(tMs) ? Math.abs(tMs - targetMs) : i;
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  const m = metNoBundle.models.ecmwf;
  return {
    tempC: safeNum(m.temperature_2m?.[bestIdx], null),
    rhPct: safeNum(m.relative_humidity_2m?.[bestIdx], null),
    windKmh: safeNum(m.wind_speed_10m?.[bestIdx], null),
    precipMm: safeNum(m.precipitation?.[bestIdx], 0),
    pressureMsl: safeNum(m.pressure_msl?.[bestIdx], null),
    uvIndex: safeNum(m.uv_index?.[bestIdx], null)
  };
}

/**
 * Computes 6-hour pressure, humidity, and temperature trends around nowIdx.
 */
export function computeSixHourTrends(ensemble, nowIdx) {
  if (!ensemble?.times?.length) {
    return {
      pressureDelta6hHpa: 0,
      pressureTrendLabel: 'Dengeli',
      humidityDelta6hPct: 0,
      humidityTrendLabel: 'Sabit',
      tempDelta6hC: 0
    };
  }
  const idxNow = clamp(nowIdx, 0, ensemble.times.length - 1);
  const idxPrev = Math.max(0, idxNow - 6);

  const pNow = safeNum(ensemble.surface_pressure?.[idxNow], 1013);
  const pPrev = safeNum(ensemble.surface_pressure?.[idxPrev], pNow);
  const dp = Number((pNow - pPrev).toFixed(1));

  const rhNow = safeNum(ensemble.relative_humidity_2m?.[idxNow], 60);
  const rhPrev = safeNum(ensemble.relative_humidity_2m?.[idxPrev], rhNow);
  const drh = Math.round(rhNow - rhPrev);

  const tNow = safeNum(ensemble.temperature_2m?.[idxNow], 10);
  const tPrev = safeNum(ensemble.temperature_2m?.[idxPrev], tNow);
  const dt = Number((tNow - tPrev).toFixed(1));

  let pressureTrendLabel = 'Dengeli';
  if (dp <= -3.0) pressureTrendLabel = 'Hızlı Düşüş (Cephe Yaklaşımı)';
  else if (dp <= -1.0) pressureTrendLabel = 'Yavaş Düşüş';
  else if (dp >= 3.0) pressureTrendLabel = 'Hızlı Yükseliş (Açılma)';
  else if (dp >= 1.0) pressureTrendLabel = 'Yavaş Yükseliş';

  let humidityTrendLabel = 'Sabit';
  if (drh >= 10) humidityTrendLabel = 'Belirgin Nem Artışı';
  else if (drh <= -10) humidityTrendLabel = 'Belirgin Kuruma';

  return {
    pressureDelta6hHpa: dp,
    pressureTrendLabel,
    humidityDelta6hPct: drh,
    humidityTrendLabel,
    tempDelta6hC: dt
  };
}

export class WeatherFusionService {
  constructor() {
    this.lastFusionMeta = null;
  }

  /**
   * Fetches primary Open-Meteo bundle and cross-validates against MET Norway,
   * dampening single-source anomalies and returning enriched fusion metadata.
   */
  async fetchFusedWeather(
    lat,
    lon,
    { forceRefresh = false, elevationHint = null, onRevalidated = null, mode = 'standard' } = {}
  ) {
    const primaryPromise = fetchMultiModelWeather(lat, lon, {
      forceRefresh,
      elevationHint,
      mode,
      onRevalidated: (freshPrimary) => {
        if (typeof onRevalidated === 'function') {
          this.crossValidateAndEnrich(freshPrimary, lat, lon, elevationHint, false)
            .then((fused) => onRevalidated(fused))
            .catch(() => onRevalidated(freshPrimary));
        }
      }
    });

    // Run MET Norway cross-validation in parallel with a short race budget so boot never stalls
    const metNoRace = Promise.race([
      fetchMetNoCached(lat, lon, elevationHint),
      new Promise((resolve) => setTimeout(() => resolve(null), 2600))
    ]);

    const [primaryBundle, metNoRes] = await Promise.all([primaryPromise, metNoRace]);
    return this.applyFusionLayer(primaryBundle, metNoRes);
  }

  async crossValidateAndEnrich(primaryBundle, lat, lon, elevationHint = null, waitFull = true) {
    const metNoRes = waitFull
      ? await fetchMetNoCached(lat, lon, elevationHint)
      : await Promise.race([fetchMetNoCached(lat, lon, elevationHint), new Promise((r) => setTimeout(() => r(null), 1500))]);
    return this.applyFusionLayer(primaryBundle, metNoRes);
  }

  applyFusionLayer(primaryBundle, metNoRes) {
    if (!primaryBundle) return primaryBundle;

    const ts = primaryBundle.cacheTimestamp || Date.parse(primaryBundle.fetchedAt || '') || Date.now();
    const ageLabel = formatRelativeAge(ts);
    const sourceMode = primaryBundle.sourceMode || 'live-api';

    let freshnessState = 'live';
    let freshnessBadge = `Canlı • ${ageLabel}`;
    if (sourceMode === 'cached-api') {
      freshnessState = 'cached';
      freshnessBadge = `Önbellek • ${ageLabel}`;
    } else if (sourceMode === 'metno-backup') {
      freshnessState = 'backup';
      freshnessBadge = `MET Norway Yedek • ${ageLabel}`;
    } else if (sourceMode === 'offline-cache' || sourceMode === 'stale-cache' || sourceMode === 'rate-limited-cache') {
      freshnessState = 'offline-cache';
      freshnessBadge = `Çevrimdışı Önbellek • ${ageLabel}`;
    } else if (sourceMode === 'physics-fallback') {
      freshnessState = 'fallback';
      freshnessBadge = 'Fizik Tahmini (Çevrimdışı)';
    }

    const sourcesUsed = sourceMode === 'metno-backup'
      ? ['MET Norway']
      : sourceMode === 'physics-fallback'
      ? ['Atmosferik Fizik Motoru']
      : ['Open-Meteo (ECMWF/GFS/ICON)'];

    let deviations = { tempC: 0, rhPct: 0, windKmh: 0, pressureHpa: 0 };
    let crossValidated = false;
    let fusionConfidencePct = sourceMode === 'physics-fallback' ? 64 : 88;

    const metBundle = metNoRes?.bundle;
    if (metBundle && sourceMode !== 'metno-backup' && sourceMode !== 'physics-fallback') {
      sourcesUsed.push('MET Norway');
      crossValidated = true;

      // Cross-validate and lightly blend next 48h where both timelines overlap
      const times = primaryBundle.times || [];
      const nowMs = Date.now();
      let startIdx = 0;
      let minDiff = Infinity;
      for (let i = 0; i < times.length; i++) {
        const d = Math.abs(Date.parse(times[i]) - nowMs);
        if (Number.isFinite(d) && d < minDiff) {
          minDiff = d;
          startIdx = i;
        }
      }

      const snapMet = alignMetNoSnapshot(metBundle, times[startIdx]);
      const ecmwf = primaryBundle.models?.ecmwf;
      if (snapMet && ecmwf) {
        const dT = snapMet.tempC !== null ? Number((snapMet.tempC - safeNum(ecmwf.temperature_2m?.[startIdx], snapMet.tempC)).toFixed(2)) : 0;
        const dRh = snapMet.rhPct !== null ? Math.round(snapMet.rhPct - safeNum(ecmwf.relative_humidity_2m?.[startIdx], snapMet.rhPct)) : 0;
        const dW = snapMet.windKmh !== null ? Number((snapMet.windKmh - safeNum(ecmwf.wind_speed_10m?.[startIdx], snapMet.windKmh)).toFixed(1)) : 0;
        const dP = snapMet.pressureMsl !== null ? Number((snapMet.pressureMsl - safeNum(ecmwf.pressure_msl?.[startIdx], snapMet.pressureMsl)).toFixed(1)) : 0;

        deviations = { tempC: dT, rhPct: dRh, windKmh: dW, pressureHpa: dP };

        // Weighted outlier damping across forecast models (82% Open-Meteo NWP + 18% MET Norway)
        const endBlend = Math.min(times.length, startIdx + 36);
        for (let i = startIdx; i < endBlend; i++) {
          const mSnap = alignMetNoSnapshot(metBundle, times[i]);
          if (!mSnap) continue;
          Object.values(primaryBundle.models || {}).forEach((modObj) => {
            if (mSnap.tempC !== null && Number.isFinite(modObj.temperature_2m?.[i])) {
              const gap = Math.abs(mSnap.tempC - modObj.temperature_2m[i]);
              const wMet = gap > 3.0 ? 0.25 : 0.16;
              modObj.temperature_2m[i] = Number((modObj.temperature_2m[i] * (1 - wMet) + mSnap.tempC * wMet).toFixed(2));
            }
            if (mSnap.rhPct !== null && Number.isFinite(modObj.relative_humidity_2m?.[i])) {
              modObj.relative_humidity_2m[i] = Math.round(clamp(modObj.relative_humidity_2m[i] * 0.84 + mSnap.rhPct * 0.16, 5, 100));
            }
            if (mSnap.windKmh !== null && Number.isFinite(modObj.wind_speed_10m?.[i])) {
              modObj.wind_speed_10m[i] = Number((modObj.wind_speed_10m[i] * 0.84 + mSnap.windKmh * 0.16).toFixed(1));
            }
          });
        }

        const absTempGap = Math.abs(dT);
        const absWindGap = Math.abs(dW);
        fusionConfidencePct = Math.round(
          clamp(96 - absTempGap * 4.5 - absWindGap * 0.55 - Math.abs(dRh) * 0.12, 58, 98)
        );
      }
    } else if (freshnessState === 'offline-cache') {
      fusionConfidencePct = 74;
    }

    const fusionMeta = {
      sourcesUsed,
      crossValidated,
      fusionConfidencePct,
      deviations,
      freshnessState,
      freshnessBadge,
      ageLabel,
      cacheTimestamp: ts
    };

    this.lastFusionMeta = fusionMeta;
    return {
      ...primaryBundle,
      fusionMeta
    };
  }
}

export const weatherFusionService = new WeatherFusionService();

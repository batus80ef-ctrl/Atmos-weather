/**
 * @file engine/routeMeteorology.js
 * Operational 4D Space-Time Highway & Mountain Pass Meteorology Profiler:
 * - Real road geometry & alternatives via OSRM Driving API (with multi-point fallback)
 * - 20-25 km spaced corridor sampling + batch Open-Meteo Elevation & 72h Hourly Forecast
 * - True ETA time progression per waypoint based on OSRM duration & vehicle profile
 * - Bourgouin precipitation phase, Road Surface Temperature, Black Ice, Fog visibility,
 *   Pass / Viaduct pinning, Windward/Föhn modulation, and Vehicle-sensitive Crosswind Gusts
 * - 24h Safest Departure Window Advisor (scanning 3h slots without extra API calls)
 */

import {
  fetchElevations,
  fetchOSRMRoute,
  fetchRouteCorridorWeather,
  clamp,
  safeDiv,
  safeNum
} from '../services/weatherService.js';
import {
  computeWetBulb,
  computeDewPoint,
  computeLCLHeight,
  computeDynamicLapseRate,
  analyzeBlackIce
} from './atmosphericPhysics.js';
import { classifyPrecipitationPhase, PRECIP_PHASES } from './precipitationSnowPhysics.js';

export const VEHICLE_PROFILES = {
  car: {
    id: 'car',
    label: 'Otomobil',
    icon: '🚗',
    durationMult: 1.0,
    crosswindWarnKmh: 45,
    crosswindCritKmh: 72,
    crosswindWeight: 1.0
  },
  truck: {
    id: 'truck',
    label: 'Ağır Vasıta / Tır',
    icon: '🚛',
    durationMult: 1.24,
    crosswindWarnKmh: 36,
    crosswindCritKmh: 58,
    crosswindWeight: 1.38
  },
  moto: {
    id: 'moto',
    label: 'Motosiklet',
    icon: '🏍️',
    durationMult: 0.95,
    crosswindWarnKmh: 26,
    crosswindCritKmh: 44,
    crosswindWeight: 1.65
  }
};

export const RISK_COLORS = {
  green: '#34d399',
  yellow: '#facc15',
  orange: '#fb923c',
  red: '#f43f5e'
};

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDegBetween(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x = Math.cos(rLat1) * Math.sin(rLat2) - Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Computes cumulative geodesic km along OSRM polyline and resamples:
 * - displayPath (~180 vertices for crisp highway mini-map rendering)
 * - corridorWaypoints (~20-25 km spacing, 14..24 meteorological sample stations)
 */
function buildCorridorFromOSRMGeometry(osrmRoute) {
  const raw = osrmRoute.geometryPoints || [];
  if (raw.length < 2) return { displayPath: [], waypoints: [], totalDistanceKm: 0 };

  const cumRawKm = new Array(raw.length).fill(0);
  for (let i = 1; i < raw.length; i++) {
    cumRawKm[i] = cumRawKm[i - 1] + haversineKm(raw[i - 1].lat, raw[i - 1].lon, raw[i].lat, raw[i].lon);
  }
  const rawTotalKm = Math.max(1, cumRawKm[cumRawKm.length - 1]);
  const totalDistanceKm = Math.max(1, safeNum(osrmRoute.distanceKm, rawTotalKm));
  const scaleFactor = totalDistanceKm / rawTotalKm;

  const fullPts = raw.map((pt, idx) => ({
    lat: pt.lat,
    lon: pt.lon,
    km: Number((cumRawKm[idx] * scaleFactor).toFixed(2)),
    frac: clamp(cumRawKm[idx] / rawTotalKm, 0, 1)
  }));

  // Downsample display geometry cleanly to max ~180 highway vertices
  const maxVerts = 180;
  const stepVert = Math.max(1, Math.floor(fullPts.length / maxVerts));
  const displayPath = [];
  for (let i = 0; i < fullPts.length; i += stepVert) {
    displayPath.push(fullPts[i]);
  }
  if (displayPath[displayPath.length - 1] !== fullPts[fullPts.length - 1]) {
    displayPath.push(fullPts[fullPts.length - 1]);
  }

  // Corridor meteorological stations spaced ~22 km apart (between 14 and 24 stations)
  const numStations = clamp(Math.round(totalDistanceKm / 22) + 1, 14, 24);
  const waypoints = [];
  let cursor = 0;

  for (let i = 0; i < numStations; i++) {
    const frac = numStations > 1 ? i / (numStations - 1) : 0;
    const targetKm = totalDistanceKm * frac;
    while (cursor < fullPts.length - 2 && fullPts[cursor + 1].km < targetKm) {
      cursor++;
    }
    const pA = fullPts[cursor];
    const pB = fullPts[Math.min(fullPts.length - 1, cursor + 1)];
    const segLen = Math.max(0.0001, pB.km - pA.km);
    const t = clamp((targetKm - pA.km) / segLen, 0, 1);
    const lat = Number((pA.lat + (pB.lat - pA.lat) * t).toFixed(4));
    const lon = Number((pA.lon + (pB.lon - pA.lon) * t).toFixed(4));

    // Bearing from look-behind / look-ahead highway points (~3 indices away if dense)
    const backPt = fullPts[Math.max(0, cursor - 2)];
    const fwdPt = fullPts[Math.min(fullPts.length - 1, cursor + 3)];
    const roadBearingDeg = Math.round(bearingDegBetween(backPt.lat, backPt.lon, fwdPt.lat, fwdPt.lon));

    waypoints.push({
      idx: i,
      frac,
      km: Number(targetKm.toFixed(1)),
      lat,
      lon,
      roadBearingDeg
    });
  }

  return { displayPath, fullPts, waypoints, totalDistanceKm: Number(totalDistanceKm.toFixed(1)) };
}

/**
 * Linearly interpolates missing, null, or NaN elevation values along a corridor.
 */
function interpolateCorridorElevations(rawElevations, fallbackElev = 200) {
  if (!Array.isArray(rawElevations) || rawElevations.length === 0) return [];
  const out = rawElevations.map((v) => {
    const n = Number(v);
    return v !== null && v !== undefined && Number.isFinite(n) ? n : null;
  });

  const firstValid = out.findIndex((v) => v !== null);
  if (firstValid === -1) return out.map(() => fallbackElev);

  for (let i = 0; i < firstValid; i++) out[i] = out[firstValid];

  let lastValid = firstValid;
  for (let i = firstValid + 1; i < out.length; i++) {
    if (out[i] !== null) {
      const span = i - lastValid;
      if (span > 1) {
        const startVal = out[lastValid];
        const endVal = out[i];
        for (let k = 1; k < span; k++) {
          out[lastValid + k] = startVal + ((endVal - startVal) * k) / span;
        }
      }
      lastValid = i;
    }
  }
  for (let i = lastValid + 1; i < out.length; i++) out[i] = out[lastValid];
  return out;
}

/**
 * Finds nearest finite numeric neighbors in a time-series array and linearly interpolates missing slots.
 */
function safeSeriesValueAt(arr, idx, defVal = 0) {
  if (!Array.isArray(arr) || arr.length === 0) return defVal;
  const direct = arr[idx];
  if (direct !== null && direct !== undefined && Number.isFinite(Number(direct))) {
    return Number(direct);
  }
  let leftIdx = -1;
  for (let i = idx - 1; i >= 0; i--) {
    if (arr[i] !== null && arr[i] !== undefined && Number.isFinite(Number(arr[i]))) {
      leftIdx = i;
      break;
    }
  }
  let rightIdx = -1;
  for (let i = idx + 1; i < arr.length; i++) {
    if (arr[i] !== null && arr[i] !== undefined && Number.isFinite(Number(arr[i]))) {
      rightIdx = i;
      break;
    }
  }
  if (leftIdx !== -1 && rightIdx !== -1) {
    const t = (idx - leftIdx) / Math.max(1, rightIdx - leftIdx);
    const lVal = Number(arr[leftIdx]);
    const rVal = Number(arr[rightIdx]);
    return lVal + (rVal - lVal) * t;
  }
  if (leftIdx !== -1) return Number(arr[leftIdx]);
  if (rightIdx !== -1) return Number(arr[rightIdx]);
  return defVal;
}

/**
 * Performs a 54-point dense elevation scan along the OSRM highway polyline to
 * lock the highest summit passes and steepest slopes into our corridor sample stations.
 */
async function buildPassLockedCorridor(osrmRoute) {
  const base = buildCorridorFromOSRMGeometry(osrmRoute);
  const fullPts = base.fullPts || [];
  if (fullPts.length < 4) {
    const elevs = interpolateCorridorElevations(await fetchElevations(base.waypoints), 200);
    return { displayPath: base.displayPath, waypoints: base.waypoints, elevations: elevs };
  }

  const sweepCount = clamp(Math.min(54, fullPts.length), 18, 54);
  const sweepPts = [];
  let cursor = 0;
  for (let i = 0; i < sweepCount; i++) {
    const frac = sweepCount > 1 ? i / (sweepCount - 1) : 0;
    const targetKm = base.totalDistanceKm * frac;
    while (cursor < fullPts.length - 2 && fullPts[cursor + 1].km < targetKm) cursor++;
    const pA = fullPts[cursor];
    const pB = fullPts[Math.min(fullPts.length - 1, cursor + 1)];
    const t = clamp((targetKm - pA.km) / Math.max(0.0001, pB.km - pA.km), 0, 1);
    const backPt = fullPts[Math.max(0, cursor - 2)];
    const fwdPt = fullPts[Math.min(fullPts.length - 1, cursor + 3)];
    sweepPts.push({
      frac,
      km: Number(targetKm.toFixed(1)),
      lat: Number((pA.lat + (pB.lat - pA.lat) * t).toFixed(4)),
      lon: Number((pA.lon + (pB.lon - pA.lon) * t).toFixed(4)),
      roadBearingDeg: Math.round(bearingDegBetween(backPt.lat, backPt.lon, fwdPt.lat, fwdPt.lon))
    });
  }

  const rawSweepElevs = await fetchElevations(sweepPts);
  const sweepElevs = interpolateCorridorElevations(rawSweepElevs, 200);

  // Detect highest summit & local pass peaks + steepest grade points
  const locked = [];
  let absMaxIdx = 0;
  for (let i = 1; i < sweepPts.length; i++) {
    if (sweepElevs[i] > sweepElevs[absMaxIdx]) absMaxIdx = i;
  }
  locked.push({ ...sweepPts[absMaxIdx], elev: sweepElevs[absMaxIdx], isLockedSummit: true });

  const gradeList = [];
  for (let i = 1; i < sweepPts.length - 1; i++) {
    const e = sweepElevs[i];
    const ePrev = sweepElevs[i - 1];
    const eNext = sweepElevs[i + 1];
    if (e >= ePrev + 30 && e >= eNext + 30 && e >= 500) {
      locked.push({ ...sweepPts[i], elev: e, isLockedSummit: true });
    }
    const dKm = Math.max(1, sweepPts[i + 1].km - sweepPts[i - 1].km);
    gradeList.push({ i, grade: Math.abs(eNext - ePrev) / dKm });
  }
  gradeList.sort((a, b) => b.grade - a.grade);
  gradeList.slice(0, 2).forEach((g) => {
    locked.push({ ...sweepPts[g.i], elev: sweepElevs[g.i], isSteepSlope: true });
  });

  // Merge locked summit/slope points with evenly spaced corridor stations (keep start/end anchored)
  const merged = [];
  base.waypoints.forEach((wp) => merged.push({ ...wp, elev: null }));
  locked.forEach((lk) => {
    const nearIdx = merged.findIndex((m) => Math.abs(m.km - lk.km) < 10 && m.idx !== 0 && m.idx !== base.waypoints.length - 1);
    if (nearIdx >= 0) {
      merged[nearIdx] = { ...lk, isLockedSummit: lk.isLockedSummit, isSteepSlope: lk.isSteepSlope };
    } else if (lk.km > 5 && lk.km < base.totalDistanceKm - 5) {
      merged.push(lk);
    }
  });

  merged.sort((a, b) => a.km - b.km);
  const finalWaypoints = merged.slice(0, 25).map((pt, idx) => ({
    idx,
    frac: base.totalDistanceKm > 0 ? clamp(pt.km / base.totalDistanceKm, 0, 1) : 0,
    km: pt.km,
    lat: pt.lat,
    lon: pt.lon,
    roadBearingDeg: pt.roadBearingDeg,
    isLockedSummit: Boolean(pt.isLockedSummit),
    isSteepSlope: Boolean(pt.isSteepSlope)
  }));

  // Fetch clean aligned elevations matching finalWaypoints indices with NaN/null gap interpolation
  const rawFinalElevations = await fetchElevations(finalWaypoints);
  const finalElevations = interpolateCorridorElevations(rawFinalElevations, 200);
  return { displayPath: base.displayPath, waypoints: finalWaypoints, elevations: finalElevations };
}

function getInterpolatedHourlySnapshot(wpWeather, targetMs) {
  const times = wpWeather?.times || [];
  const h = wpWeather?.hourly || {};
  if (!times.length) return {};

  // Convert Open-Meteo local/auto timestamp strings ("YYYY-MM-DDTHH:MM") safely
  let idx0 = 0;
  let frac = 0;
  let prevMs = Date.parse(times[0]);

  if (targetMs <= prevMs) {
    idx0 = 0;
    frac = 0;
  } else {
    let found = false;
    for (let i = 1; i < times.length; i++) {
      const curMs = Date.parse(times[i]);
      if (targetMs <= curMs) {
        idx0 = i - 1;
        frac = clamp((targetMs - prevMs) / Math.max(1, curMs - prevMs), 0, 1);
        found = true;
        break;
      }
      prevMs = curMs;
    }
    if (!found) {
      idx0 = times.length - 1;
      frac = 0;
    }
  }
  const idx1 = Math.min(times.length - 1, idx0 + 1);

  const lerpKey = (key, defVal = 0) => {
    const arr = h[key];
    if (!Array.isArray(arr) || arr.length === 0) return defVal;
    const a = safeSeriesValueAt(arr, idx0, defVal);
    const b = safeSeriesValueAt(arr, idx1, a);
    return a + (b - a) * frac;
  };

  const wd0 = safeSeriesValueAt(h.wind_direction_10m, idx0, 220);
  const wd1 = safeSeriesValueAt(h.wind_direction_10m, idx1, wd0);
  const dDiff = ((wd1 - wd0 + 540) % 360) - 180;
  const windDirDeg = Math.round((wd0 + dDiff * frac + 360) % 360);

  return {
    temperature_2m: lerpKey('temperature_2m', 8),
    relative_humidity_2m: clamp(lerpKey('relative_humidity_2m', 70), 5, 100),
    precipitation: Math.max(0, lerpKey('precipitation', 0)),
    cloud_cover: clamp(lerpKey('cloud_cover', 50), 0, 100),
    cloud_cover_low: clamp(lerpKey('cloud_cover_low', 35), 0, 100),
    cloud_cover_mid: clamp(lerpKey('cloud_cover_mid', 30), 0, 100),
    cloud_cover_high: clamp(lerpKey('cloud_cover_high', 25), 0, 100),
    visibility: clamp(lerpKey('visibility', 18000), 50, 50000),
    wind_speed_10m: Math.max(0, lerpKey('wind_speed_10m', 12)),
    wind_direction_10m: windDirDeg,
    wind_gusts_10m: Math.max(0, lerpKey('wind_gusts_10m', 20)),
    temperature_1000hPa: lerpKey('temperature_1000hPa', 9),
    temperature_925hPa: lerpKey('temperature_925hPa', 4),
    temperature_850hPa: lerpKey('temperature_850hPa', 0),
    temperature_700hPa: lerpKey('temperature_700hPa', -9),
    relative_humidity_925hPa: clamp(lerpKey('relative_humidity_925hPa', 70), 5, 100),
    relative_humidity_850hPa: clamp(lerpKey('relative_humidity_850hPa', 65), 5, 100),
    relative_humidity_700hPa: clamp(lerpKey('relative_humidity_700hPa', 55), 5, 100),
    wind_speed_850hPa: Math.max(0, lerpKey('wind_speed_850hPa', 26)),
    wind_speed_500hPa: Math.max(0, lerpKey('wind_speed_500hPa', 50)),
    geopotential_height_1000hPa: lerpKey('geopotential_height_1000hPa', 115),
    geopotential_height_925hPa: lerpKey('geopotential_height_925hPa', 765),
    geopotential_height_850hPa: lerpKey('geopotential_height_850hPa', 1450),
    geopotential_height_700hPa: lerpKey('geopotential_height_700hPa', 3000),
    geopotential_height_500hPa: lerpKey('geopotential_height_500hPa', 5500),
    freezing_level_height: clamp(lerpKey('freezing_level_height', 1600), 0, 5500),
    shortwave_radiation: Math.max(0, lerpKey('shortwave_radiation', 0))
  };
}

/**
 * Evaluates full 4D ETA route physics across all waypoints for a given departure time and vehicle profile.
 * Zero network calls inside this function so departure optimization & vehicle switching run in < 2ms.
 */
export function evaluateRouteForDeparture(corridorContext, departureMs, vehicleKey = 'car') {
  const {
    origin,
    destination,
    activeRoute,
    displayPath,
    baseWaypoints,
    elevations,
    corridorWeather,
    routesList
  } = corridorContext;

  const vehicle = VEHICLE_PROFILES[vehicleKey] || VEHICLE_PROFILES.car;
  const totalDistanceKm = activeRoute.distanceKm;
  const baseDurationSec = activeRoute.durationSec * vehicle.durationMult;
  const segKm = Math.max(0.5, safeDiv(totalDistanceKm, Math.max(1, baseWaypoints.length - 1), 15));

  const toRad = (d) => (d * Math.PI) / 180;

  let maxPassElevation = -Infinity;
  let maxPassIdx = 0;
  let minRouteTempC = Infinity;
  let maxWindGustKmh = 0;
  let maxCrosswindKmh = 0;
  let minVisibilityM = Infinity;
  let maxFohnWarmingC = 0;
  let maxOrographicBoostPct = 0;
  let maxIceLoadMm = 0;
  let maxIceLoadGm = 0;
  let maxRotorRiskScore = 0;
  let fohnZoneCount = 0;
  let windwardZoneCount = 0;
  let blackIceCount = 0;
  let snowWaypoints = 0;
  let passCount = 0;
  let viaductCount = 0;
  let riskSum = 0;
  let maxSegRisk = 0;

  const cleanElevations = interpolateCorridorElevations(elevations, 200);

  let curEtaMs = departureMs;
  let totalWeatherAdjustedSec = 0;

  const isValidWpWeather = (wx) => Array.isArray(wx?.times) && wx.times.length > 0 && wx.hourly;
  const resolveWaypointWeatherSnapshot = (idx, targetMs, fallbackElev) => {
    const directWx = corridorWeather[idx];
    if (isValidWpWeather(directWx)) {
      return {
        snap: getInterpolatedHourlySnapshot(directWx, targetMs),
        refGridElev: safeNum(directWx.gridElevation, fallbackElev)
      };
    }
    let leftIdx = -1;
    for (let j = idx - 1; j >= 0; j--) {
      if (isValidWpWeather(corridorWeather[j])) { leftIdx = j; break; }
    }
    let rightIdx = -1;
    for (let j = idx + 1; j < corridorWeather.length; j++) {
      if (isValidWpWeather(corridorWeather[j])) { rightIdx = j; break; }
    }
    if (leftIdx !== -1 && rightIdx !== -1) {
      const sL = getInterpolatedHourlySnapshot(corridorWeather[leftIdx], targetMs);
      const sR = getInterpolatedHourlySnapshot(corridorWeather[rightIdx], targetMs);
      const t = (idx - leftIdx) / Math.max(1, rightIdx - leftIdx);
      const blended = {};
      for (const k of Object.keys(sL)) {
        if (k === 'wind_direction_10m') {
          const dDiff = ((sR[k] - sL[k] + 540) % 360) - 180;
          blended[k] = Math.round((sL[k] + dDiff * t + 360) % 360);
        } else {
          blended[k] = sL[k] + (sR[k] - sL[k]) * t;
        }
      }
      const gL = safeNum(corridorWeather[leftIdx].gridElevation, fallbackElev);
      const gR = safeNum(corridorWeather[rightIdx].gridElevation, gL);
      return { snap: blended, refGridElev: gL + (gR - gL) * t };
    }
    if (leftIdx !== -1) {
      return {
        snap: getInterpolatedHourlySnapshot(corridorWeather[leftIdx], targetMs),
        refGridElev: safeNum(corridorWeather[leftIdx].gridElevation, fallbackElev)
      };
    }
    if (rightIdx !== -1) {
      return {
        snap: getInterpolatedHourlySnapshot(corridorWeather[rightIdx], targetMs),
        refGridElev: safeNum(corridorWeather[rightIdx].gridElevation, fallbackElev)
      };
    }
    return {
      snap: getInterpolatedHourlySnapshot({ times: ['1970-01-01T00:00'], hourly: {} }, targetMs),
      refGridElev: fallbackElev
    };
  };

  const waypoints = [];
  for (let i = 0; i < baseWaypoints.length; i++) {
    const wp = baseWaypoints[i];
    const elev = Math.round(safeNum(cleanElevations[i], 200));
    const prevElev = Math.round(safeNum(cleanElevations[Math.max(0, i - 1)], elev));
    const nextElev = Math.round(safeNum(cleanElevations[Math.min(baseWaypoints.length - 1, i + 1)], elev));
    const spanKm = (i === 0 || i === baseWaypoints.length - 1) ? segKm : segKm * 2;
    const routeSlope = safeDiv(nextElev - prevElev, spanKm * 1000, 0);
    const gradePct = Number((routeSlope * 100).toFixed(2));

    const etaMs = curEtaMs;
    const etaDate = new Date(etaMs);
    const etaLabel = `${String(etaDate.getHours()).padStart(2, '0')}:${String(etaDate.getMinutes()).padStart(2, '0')}`;
    const etaFull = `${String(etaDate.getDate()).padStart(2, '0')}.${String(etaDate.getMonth() + 1).padStart(2, '0')} ${etaLabel}`;

    const { snap, refGridElev } = resolveWaypointWeatherSnapshot(i, etaMs, elev);
    const lapseInfo = computeDynamicLapseRate(snap);

    // Windward orographic boost vs Leeward Föhn modulation along real road tangent bearing
    const windTowardRad = toRad((snap.wind_direction_10m + 180) % 360);
    const roadBearingRad = toRad(wp.roadBearingDeg);
    const windAlignment = Math.cos(windTowardRad - roadBearingRad);
    const orographicFlow = routeSlope * windAlignment * clamp(snap.wind_speed_10m / 18, 0.25, 2.2);

    let fohnEffectC = 0;
    let orographicFactor = 1.0;
    let rhAdjust = 0;
    let terrainRegime = 'Nötr';

    if (orographicFlow > 0.0022) {
      terrainRegime = 'Rüzgar Üstü (Oroğrafik)';
      windwardZoneCount++;
      orographicFactor = Number(clamp(1 + orographicFlow * 26, 1.05, 1.55).toFixed(2));
      fohnEffectC = Number((-clamp(orographicFlow * 28, 0.1, 0.9)).toFixed(1));
      rhAdjust = clamp(orographicFlow * 220, 2, 10);
      maxOrographicBoostPct = Math.max(maxOrographicBoostPct, Math.round((orographicFactor - 1) * 100));
    } else if (orographicFlow < -0.0022) {
      terrainRegime = 'Rüzgar Altı (Föhn)';
      fohnZoneCount++;
      fohnEffectC = Number(clamp(-orographicFlow * 95, 0.3, 3.4).toFixed(1));
      orographicFactor = Number(clamp(1 + orographicFlow * 14, 0.55, 0.95).toFixed(2));
      rhAdjust = -clamp(-orographicFlow * 420, 3, 18);
      maxFohnWarmingC = Math.max(maxFohnWarmingC, fohnEffectC);
    }

    const deltaElev = elev - refGridElev;
    const tempC = Number((snap.temperature_2m - (deltaElev / 1000) * lapseInfo.effectiveLapseCPerKm + fohnEffectC).toFixed(1));
    const rh = clamp(snap.relative_humidity_2m + rhAdjust, 15, 100);
    const precip = Number(Math.max(0, snap.precipitation * orographicFactor).toFixed(2));
    const ridgeBoost = 1 + clamp(Math.max(0, elev - 600) / 2500, 0, 0.45);
    const windKmh = Number((snap.wind_speed_10m * ridgeBoost).toFixed(1));
    const windGustKmh = Number((snap.wind_gusts_10m * ridgeBoost).toFixed(1));

    // Crosswind component perpendicular to the OSRM road direction
    const relWindRad = toRad(snap.wind_direction_10m - wp.roadBearingDeg);
    const crosswindGustKmh = Number(Math.abs(Math.sin(relWindRad) * windGustKmh).toFixed(1));
    const crosswindRatio = clamp(
      (crosswindGustKmh - vehicle.crosswindWarnKmh * 0.65) /
      Math.max(8, vehicle.crosswindCritKmh - vehicle.crosswindWarnKmh * 0.65),
      0,
      1.35
    );
    const crosswindRiskScore = Math.round(clamp(crosswindRatio * 82 * vehicle.crosswindWeight * 0.8, 0, 100));
    const crosswindLevel =
      crosswindGustKmh >= vehicle.crosswindCritKmh
        ? 'Kritik Yan Rüzgar'
        : crosswindGustKmh >= vehicle.crosswindWarnKmh
        ? 'Yüksek Yan Rüzgar'
        : crosswindGustKmh >= vehicle.crosswindWarnKmh * 0.7
        ? 'Orta Yan Rüzgar'
        : 'Düşük';

    const wpSnap = {
      ...snap,
      temperature_2m: tempC,
      relative_humidity_2m: rh,
      precipitation: precip,
      wind_speed_10m: windKmh,
      wind_gusts_10m: windGustKmh
    };

    // Bourgouin 4-pressure-layer precipitation phase
    const phaseInfo = classifyPrecipitationPhase(wpSnap, elev);
    const blackIce = analyzeBlackIce(wpSnap, precip, phaseInfo.snowFraction > 0.5 && precip > 0.2 ? 2 : 0);

    // Fog / Mountain Pass Visibility physics
    const dewPt = computeDewPoint(tempC, rh);
    const lclAgl = computeLCLHeight(tempC, dewPt);
    let visibilityM = snap.visibility;
    if (lclAgl < 240 && rh >= 88 && snap.cloud_cover_low >= 45) {
      visibilityM = Math.min(visibilityM, Math.round(clamp(lclAgl * 3.8 + (100 - rh) * 35, 120, 1800)));
    }
    if (phaseInfo.snowFraction >= 0.7 && precip >= 1.2 && windGustKmh >= 35) {
      visibilityM = Math.min(visibilityM, Math.round(clamp(1600 - precip * 220 - windGustKmh * 10, 150, 2200)));
    }
    visibilityM = Math.round(clamp(visibilityM, 80, 30000));
    const fogRiskScore = visibilityM < 300 ? 78 : visibilityM < 800 ? 52 : visibilityM < 1800 ? 28 : 0;
    const visibilityLabel =
      visibilityM < 300 ? 'Yoğun Sis' : visibilityM < 1000 ? 'Sis / Düşük Görüş' : visibilityM < 2500 ? 'Puslu' : 'Açık';

    // Ice Load & Rotor Turbulence
    let iceLoadMm = 0;
    if (phaseInfo.phase === PRECIP_PHASES.FREEZING_RAIN || phaseInfo.phase === PRECIP_PHASES.SLEET) {
      iceLoadMm = clamp(precip * (0.45 + windKmh / 80) * clamp(1 - tempC * 0.08, 0.5, 1.4), 0.2, 18);
    } else if (tempC <= 0.5 && tempC >= -8.0 && rh >= 82 && (snap.cloud_cover >= 55 || snap.cloud_cover_low >= 45)) {
      iceLoadMm = clamp(((rh - 78) / 22) * (windKmh / 32) * (1 - Math.abs(tempC + 3) / 6.5) * 2.5, 0.1, 6.5);
    }
    iceLoadMm = Number(iceLoadMm.toFixed(1));
    const iceLoadGm = Math.round(iceLoadMm * 38);

    const leeFactor = orographicFlow < -0.002 ? Math.abs(orographicFlow) * 1450 : 0;
    const rotorRiskScore = Math.round(
      clamp(leeFactor + Math.max(0, windGustKmh - 26) * 1.15 + Math.max(0, elev - 750) / 55, 0, 100)
    );
    const rotorRiskLabel =
      rotorRiskScore >= 65 ? 'Kritik Rotör' : rotorRiskScore >= 40 ? 'Yüksek' : rotorRiskScore >= 20 ? 'Orta' : 'Düşük';

    // Weather-adjusted segment travel speed multiplier (realistic ETA penalty on snow/ice/fog)
    let weatherSpeedMult = 1.0;
    if ((phaseInfo.snowFraction >= 0.5 && precip >= 0.15) || phaseInfo.phase === PRECIP_PHASES.FREEZING_RAIN) {
      weatherSpeedMult = 0.65; // -35% speed on snow / freezing rain
    } else if (visibilityM < 400) {
      weatherSpeedMult = 0.70; // -30% speed in dense fog
    } else if (phaseInfo.phase === PRECIP_PHASES.SLEET || blackIce.riskScore >= 55) {
      weatherSpeedMult = 0.75; // -25% speed on sleet / high black ice risk
    } else if (visibilityM < 1000) {
      weatherSpeedMult = 0.82; // -18% speed in fog
    } else if (precip >= 2.5 || crosswindGustKmh >= vehicle.crosswindWarnKmh) {
      weatherSpeedMult = 0.85; // -15% speed in heavy rain / strong crosswind
    } else if (precip >= 0.2) {
      weatherSpeedMult = 0.92; // -8% speed in wet rain
    }

    // Advance curEtaMs to next waypoint using distance ratio & weather speed adjustment
    if (i < baseWaypoints.length - 1) {
      const nextWp = baseWaypoints[i + 1];
      const deltaFrac = Math.max(0, nextWp.frac - wp.frac);
      const baseSegSec = deltaFrac * baseDurationSec;
      const adjustedSegSec = baseSegSec / weatherSpeedMult;
      totalWeatherAdjustedSec += adjustedSegSec;
      curEtaMs += adjustedSegSec * 1000;
    }

    // Pass & Viaduct topographic detection
    const isLocalPeak = elev > prevElev + 20 && elev >= nextElev + 20;
    const isHighPass = Boolean(wp.isLockedSummit) || elev >= 800 || (elev >= 550 && isLocalPeak && Math.abs(gradePct) >= 1.2);
    const isViaductZone = !isHighPass && (Boolean(wp.isSteepSlope) || (Math.abs(gradePct) >= 3.2 && elev >= 350) || (crosswindGustKmh >= 34 && elev >= 450));

    // Composite Segment Operational Risk (0..100) -> green / yellow / orange / red
    const phaseDanger =
      phaseInfo.phase === PRECIP_PHASES.FREEZING_RAIN
        ? 85
        : phaseInfo.phase === PRECIP_PHASES.DRY_SNOW || phaseInfo.phase === PRECIP_PHASES.WET_SNOW
        ? 46 + clamp(precip * 10, 0, 35)
        : phaseInfo.phase === PRECIP_PHASES.SLEET
        ? 54
        : precip >= 3
        ? 36
        : precip >= 0.3
        ? 22
        : 0;

    const segmentRiskScore = Math.round(
      clamp(
        Math.max(
          blackIce.riskScore * 0.92,
          phaseDanger,
          crosswindRiskScore,
          fogRiskScore,
          iceLoadMm * 14,
          rotorRiskScore * 0.72
        ) +
          (blackIce.riskScore >= 40 && precip >= 0.2 ? 12 : 0) +
          (crosswindRiskScore >= 45 && blackIce.riskScore >= 35 ? 10 : 0),
        0,
        100
      )
    );

    const riskTier =
      segmentRiskScore >= 75
        ? 'red'
        : segmentRiskScore >= 50
        ? 'orange'
        : segmentRiskScore >= 25
        ? 'yellow'
        : 'green';
    const riskColor = RISK_COLORS[riskTier];
    const riskTierLabel =
      riskTier === 'red'
        ? 'Kritik Geçit Tehlikesi'
        : riskTier === 'orange'
        ? 'Buzlanma / Kar / Yan Rüzgar'
        : riskTier === 'yellow'
        ? 'Islak / Sis'
        : 'Güvenli';

    if (elev > maxPassElevation) {
      maxPassElevation = elev;
      maxPassIdx = i;
    }
    minRouteTempC = Math.min(minRouteTempC, tempC);
    maxWindGustKmh = Math.max(maxWindGustKmh, windGustKmh);
    maxCrosswindKmh = Math.max(maxCrosswindKmh, crosswindGustKmh);
    minVisibilityM = Math.min(minVisibilityM, visibilityM);
    maxIceLoadMm = Math.max(maxIceLoadMm, iceLoadMm);
    maxIceLoadGm = Math.max(maxIceLoadGm, iceLoadGm);
    maxRotorRiskScore = Math.max(maxRotorRiskScore, rotorRiskScore);
    if (blackIce.riskScore >= 40) blackIceCount++;
    if (phaseInfo.snowFraction >= 0.4 && precip >= 0.1) snowWaypoints++;
    if (isViaductZone) viaductCount++;
    riskSum += segmentRiskScore;
    maxSegRisk = Math.max(maxSegRisk, segmentRiskScore);

    waypoints.push({
      ...wp,
      etaMs,
      etaLabel,
      etaFull,
      weatherSpeedPct: Math.round(weatherSpeedMult * 100),
      elevationM: elev,
      gradePct,
      tempC,
      wetBulbC: computeWetBulb(tempC, rh),
      rh: Math.round(rh),
      precipMm: precip,
      phase: phaseInfo.phase,
      bourgouinPA: phaseInfo.bourgouinPA,
      bourgouinNA: phaseInfo.bourgouinNA,
      snowFraction: phaseInfo.snowFraction,
      windKmh,
      windGustKmh,
      windDirDeg: snap.wind_direction_10m,
      crosswindGustKmh,
      crosswindRiskScore,
      crosswindLevel,
      wind850Kmh: Number(snap.wind_speed_850hPa.toFixed(1)),
      wind500Kmh: Number(snap.wind_speed_500hPa.toFixed(1)),
      cloudLow: Math.round(snap.cloud_cover_low),
      cloudMid: Math.round(snap.cloud_cover_mid),
      cloudHigh: Math.round(snap.cloud_cover_high),
      visibilityM,
      visibilityLabel,
      fogRiskScore,
      fohnEffectC,
      orographicFactor,
      terrainRegime,
      iceLoadMm,
      iceLoadGm,
      rotorRiskScore,
      rotorRiskLabel,
      blackIceRisk: blackIce.riskScore,
      blackIceLevel: blackIce.level,
      roadSurfaceTemp: blackIce.roadSurfaceTemp,
      snowLineM: Math.round(clamp(snap.freezing_level_height - 220, 0, 4800)),
      fzLevelM: Math.round(clamp(snap.freezing_level_height, 0, 5500)),
      segmentRiskScore,
      riskTier,
      riskColor,
      riskTierLabel,
      isPass: isHighPass,
      isViaduct: isViaductZone,
      isHighestPass: false
    });
  }

  if (waypoints[maxPassIdx]) {
    waypoints[maxPassIdx].isPass = true;
    waypoints[maxPassIdx].isHighestPass = true;
  }
  passCount = waypoints.filter((w) => w.isPass).length;

  const avgRisk = Math.round(safeDiv(riskSum, waypoints.length, 0));
  const overallRiskScore = Math.round(clamp(avgRisk * 0.55 + maxSegRisk * 0.45, 0, 100));

  const maxRotorRiskLabel =
    maxRotorRiskScore >= 65 ? 'Kritik Rotör' : maxRotorRiskScore >= 40 ? 'Yüksek' : maxRotorRiskScore >= 20 ? 'Orta' : 'Düşük';

  let routeVerdict = 'Güzergah Açık & Güvenli';
  if (overallRiskScore >= 70 || blackIceCount >= 3 || snowWaypoints >= 4 || maxCrosswindKmh >= vehicle.crosswindCritKmh) {
    routeVerdict = 'Yüksek Geçit / Yol Riski (Buzlanma, Kar veya Kritik Yan Rüzgar)';
  } else if (overallRiskScore >= 35 || blackIceCount >= 1 || snowWaypoints >= 1 || minVisibilityM < 900 || maxCrosswindKmh >= vehicle.crosswindWarnKmh) {
    routeVerdict = 'Geçit ve Viyadüklerde Dikkat (Buz, Sis veya Yan Rüzgar)';
  }

  const finalDurationSec = Math.max(baseDurationSec, totalWeatherAdjustedSec || baseDurationSec);
  const weatherDelayMin = Math.max(0, Math.round((finalDurationSec - baseDurationSec) / 60));
  const totalHours = Math.floor(finalDurationSec / 3600);
  const totalMins = Math.round((finalDurationSec % 3600) / 60);
  const durationLabel = `${totalHours}s ${String(totalMins).padStart(2, '0')}dk${weatherDelayMin >= 5 ? ` (+${weatherDelayMin} dk hava)` : ''}`;
  const arrivalDate = new Date(departureMs + finalDurationSec * 1000);
  const arrivalLabel = `${String(arrivalDate.getHours()).padStart(2, '0')}:${String(arrivalDate.getMinutes()).padStart(2, '0')}`;

  return {
    originName: origin.name || `${origin.lat.toFixed(2)}, ${origin.lon.toFixed(2)}`,
    destinationName: destination.name || `${destination.lat.toFixed(2)}, ${destination.lon.toFixed(2)}`,
    origin,
    destination,
    vehicleKey: vehicle.id,
    vehicleLabel: vehicle.label,
    vehicleIcon: vehicle.icon,
    departureMs,
    departureLabel: `${String(new Date(departureMs).getHours()).padStart(2, '0')}:${String(new Date(departureMs).getMinutes()).padStart(2, '0')}`,
    arrivalLabel,
    durationLabel,
    weatherDelayMin,
    durationSec: Math.round(finalDurationSec),
    routeSourceMode: activeRoute.sourceMode,
    routeCacheTimestamp: activeRoute.cacheTimestamp || null,
    activeRouteIndex: activeRoute.index,
    activeRouteSummary: activeRoute.summaryName,
    alternatives: (routesList || []).map((r) => ({
      index: r.index,
      distanceKm: r.distanceKm,
      durationLabel: `${Math.floor((r.durationSec * vehicle.durationMult) / 3600)}s ${String(Math.round(((r.durationSec * vehicle.durationMult) % 3600) / 60)).padStart(2, '0')}dk`,
      summaryName: r.summaryName
    })),
    totalDistanceKm,
    maxPassElevation: Math.round(maxPassElevation),
    maxPassKm: waypoints[maxPassIdx]?.km ?? 0,
    passCount,
    viaductCount,
    minRouteTempC: Number(minRouteTempC.toFixed(1)),
    maxWindGustKmh: Math.round(maxWindGustKmh),
    maxCrosswindKmh: Math.round(maxCrosswindKmh),
    minVisibilityM,
    maxFohnWarmingC: Number(maxFohnWarmingC.toFixed(1)),
    maxOrographicBoostPct,
    maxIceLoadMm: Number(maxIceLoadMm.toFixed(1)),
    maxIceLoadGm,
    maxRotorRiskScore,
    maxRotorRiskLabel,
    fohnZoneCount,
    windwardZoneCount,
    blackIceWaypoints: blackIceCount,
    snowWaypoints,
    avgRiskScore: avgRisk,
    overallRiskScore,
    routeVerdict,
    displayPath,
    waypoints
  };
}

/**
 * Scans the next 24 hours in 3-hour departure slots to recommend the lowest-risk departure time.
 */
export function findSafestDepartureWindow(corridorContext, vehicleKey = 'car', currentDepartureMs = Date.now()) {
  const anchorMs = Date.now();
  const slots = [];
  for (let offH = 0; offH <= 24; offH += 3) {
    const depMs = anchorMs + offH * 3600000;
    const sim = evaluateRouteForDeparture(corridorContext, depMs, vehicleKey);
    slots.push({
      offsetHours: offH,
      departureMs: depMs,
      departureLabel: sim.departureLabel,
      riskScore: sim.overallRiskScore,
      blackIceCount: sim.blackIceWaypoints,
      maxCrosswindKmh: sim.maxCrosswindKmh,
      minTempC: sim.minRouteTempC
    });
  }

  slots.sort((a, b) => a.riskScore - b.riskScore || a.blackIceCount - b.blackIceCount || a.offsetHours - b.offsetHours);
  const best = slots[0];
  const currentEval = evaluateRouteForDeparture(corridorContext, currentDepartureMs, vehicleKey);
  const d = new Date(best.departureMs);
  const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  const text =
    best.offsetHours === 0
      ? `En Güvenli Kalkış Penceresi: Şimdi (${timeStr}) — Önümüzdeki 24s içinde en düşük yol riski (%${best.riskScore}).`
      : `En Güvenli Kalkış Saati: ${timeStr} (+${best.offsetHours}s sonra) — Güzergah riski %${currentEval.overallRiskScore} → %${best.riskScore}'a düşüyor (Min ${best.minTempC}°C, Maks. Yan Rüzgar ${best.maxCrosswindKmh} km/sa).`;

  return {
    best,
    slots,
    advisorText: text
  };
}

/**
 * Main entry point: Fetches OSRM routes + corridor elevations + 72h weather batch,
 * evaluates chosen route alternative + 4D ETA + Safest Departure Advisor,
 * and returns `{ report, corridorContext, advisor }`.
 */
export async function analyzeRouteMeteorology(
  origin,
  destination,
  {
    routeIndex = 0,
    departureMs = Date.now(),
    vehicleKey = 'car',
    cachedContext = null
  } = {}
) {
  const lat1 = safeNum(origin.lat, 41.0082);
  const lon1 = safeNum(origin.lon, 28.9784);
  const lat2 = safeNum(destination.lat, 39.9334);
  const lon2 = safeNum(destination.lon, 32.8597);

  let corridorContext = cachedContext;

  const sameEndpoints =
    corridorContext &&
    Math.abs(corridorContext.origin.lat - lat1) < 0.005 &&
    Math.abs(corridorContext.origin.lon - lon1) < 0.005 &&
    Math.abs(corridorContext.destination.lat - lat2) < 0.005 &&
    Math.abs(corridorContext.destination.lon - lon2) < 0.005;

  let routesList = sameEndpoints ? corridorContext.routesList : null;
  if (!routesList) {
    routesList = await fetchOSRMRoute(lat1, lon1, lat2, lon2);
  }

  const targetRoute = routesList[clamp(routeIndex, 0, routesList.length - 1)] || routesList[0];

  if (!sameEndpoints || corridorContext.activeRoute.index !== targetRoute.index) {
    const { displayPath, waypoints, elevations } = await buildPassLockedCorridor(targetRoute);
    const corridorWeather = await fetchRouteCorridorWeather(waypoints);
    corridorContext = {
      origin: { lat: lat1, lon: lon1, name: origin.name },
      destination: { lat: lat2, lon: lon2, name: destination.name },
      routesList,
      activeRoute: targetRoute,
      displayPath,
      baseWaypoints: waypoints,
      elevations,
      corridorWeather
    };
  }

  const report = evaluateRouteForDeparture(corridorContext, departureMs, vehicleKey);
  const advisor = findSafestDepartureWindow(corridorContext, vehicleKey, departureMs);
  report.advisorText = advisor.advisorText;
  report.advisorBest = advisor.best;

  return { report, corridorContext, advisor };
}

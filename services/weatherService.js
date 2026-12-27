/**
 * @file services/weatherService.js
 * Multi-model Open-Meteo data client (ECMWF IFS, NOAA GFS, DWD ICON),
 * Upper-atmosphere pressure levels, Air Quality, Elevation, Geocoding, Archive,
 * IndexedDB + memory caching, redundant OSRM routing, and deterministic physics fallback engine.
 */

import { idbGet, idbGetEntry, idbSet } from './idbCache.js';

export const STANDARD_HOURLY_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'dew_point_2m',
  'apparent_temperature',
  'precipitation',
  'rain',
  'showers',
  'snowfall',
  'snow_depth',
  'freezing_level_height',
  'surface_pressure',
  'pressure_msl',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'visibility',
  'wind_speed_10m',
  'wind_speed_80m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'shortwave_radiation',
  'uv_index',
  'precipitation_probability'
];

export const HOURLY_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'dew_point_2m',
  'apparent_temperature',
  'precipitation',
  'rain',
  'showers',
  'snowfall',
  'snow_depth',
  'freezing_level_height',
  'surface_pressure',
  'pressure_msl',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'visibility',
  'wind_speed_10m',
  'wind_speed_80m',
  'wind_speed_120m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'cape',
  'convective_inhibition',
  'shortwave_radiation',
  'uv_index',
  'soil_moisture_0_to_1cm',
  'temperature_1000hPa',
  'temperature_925hPa',
  'temperature_850hPa',
  'temperature_700hPa',
  'temperature_500hPa',
  'relative_humidity_925hPa',
  'relative_humidity_850hPa',
  'relative_humidity_700hPa',
  'wind_speed_925hPa',
  'wind_speed_850hPa',
  'wind_speed_500hPa',
  'wind_direction_850hPa',
  'wind_direction_500hPa',
  'geopotential_height_1000hPa',
  'geopotential_height_925hPa',
  'geopotential_height_850hPa',
  'geopotential_height_700hPa',
  'geopotential_height_500hPa'
];

export const MODELS = [
  { id: 'ecmwf_ifs025', key: 'ecmwf', label: 'ECMWF IFS 0.25°', weight: 0.42 },
  { id: 'gfs_seamless', key: 'gfs', label: 'NOAA GFS Seamless', weight: 0.30 },
  { id: 'icon_seamless', key: 'icon', label: 'DWD ICON Seamless', weight: 0.28 }
];

const ENDPOINTS = {
  forecast: 'https://api.open-meteo.com/v1/forecast',
  previousRuns: 'https://previous-runs-api.open-meteo.com/v1/forecast',
  ensemble: 'https://ensemble-api.open-meteo.com/v1/ensemble',
  archive: 'https://archive-api.open-meteo.com/v1/archive',
  airQuality: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  elevation: 'https://api.open-meteo.com/v1/elevation',
  geocoding: 'https://geocoding-api.open-meteo.com/v1/search',
  rainviewer: 'https://api.rainviewer.com/public/weather-maps.json',
  osrm: 'https://router.project-osrm.org/route/v1/driving',
  osrmBackup: 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
  metar: 'https://aviationweather.gov/api/data/metar',
  metNo: 'https://api.met.no/weatherapi/locationforecast/2.0/compact'
};

export function getActiveNWPRunCycle() {
  const utcH = new Date().getUTCHours();
  const cycleH = Math.floor(((utcH - 3 + 24) % 24) / 6) * 6;
  return `${String(cycleH).padStart(2, '0')}Z`;
}

export const PRESET_LOCATIONS = [
  { name: 'İstanbul', admin1: 'Marmara', country: 'Türkiye', latitude: 41.0082, longitude: 28.9784, elevation: 39 },
  { name: 'Ankara', admin1: 'İç Anadolu', country: 'Türkiye', latitude: 39.9334, longitude: 32.8597, elevation: 891 },
  { name: 'Erzurum', admin1: 'Doğu Anadolu', country: 'Türkiye', latitude: 39.9043, longitude: 41.2679, elevation: 1890 },
  { name: 'Uludağ (Bursa)', admin1: 'Marmara', country: 'Türkiye', latitude: 40.0706, longitude: 29.2215, elevation: 2150 },
  { name: 'Bolu Dağı Geçidi', admin1: 'Karadeniz', country: 'Türkiye', latitude: 40.7575, longitude: 31.4310, elevation: 1120 },
  { name: 'Trabzon', admin1: 'Karadeniz', country: 'Türkiye', latitude: 41.0027, longitude: 39.7168, elevation: 45 },
  { name: 'İzmir', admin1: 'Ege', country: 'Türkiye', latitude: 38.4237, longitude: 27.1428, elevation: 25 },
  { name: 'Antalya', admin1: 'Akdeniz', country: 'Türkiye', latitude: 36.8969, longitude: 30.7133, elevation: 48 },
  { name: 'Kayseri (Erciyes)', admin1: 'İç Anadolu', country: 'Türkiye', latitude: 38.5453, longitude: 35.4871, elevation: 2210 },
  { name: 'Kars', admin1: 'Doğu Anadolu', country: 'Türkiye', latitude: 40.6013, longitude: 43.0975, elevation: 1768 },
  { name: 'Zürih', admin1: 'Zürich', country: 'İsviçre', latitude: 47.3769, longitude: 8.5417, elevation: 408 },
  { name: 'Oslo', admin1: 'Oslo', country: 'Norveç', latitude: 59.9139, longitude: 10.7522, elevation: 23 },
  { name: 'Reykjavik', admin1: 'Capital', country: 'İzlanda', latitude: 64.1466, longitude: -21.9426, elevation: 14 },
  { name: 'Denver', admin1: 'Colorado', country: 'ABD', latitude: 39.7392, longitude: -104.9903, elevation: 1609 }
];

const memoryCache = new Map();
const CACHE_TTL_MS = 20 * 60 * 1000;

export function clamp(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function safeDiv(num, den, fallback = 0) {
  const n = Number(num);
  const d = Number(den);
  if (!Number.isFinite(n) || !Number.isFinite(d) || Math.abs(d) < 1e-9) return fallback;
  return n / d;
}

export function safeNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function cacheKey(prefix, lat, lon, extra = '') {
  return `atmos_pro_v2_${prefix}_${Number(lat).toFixed(2)}_${Number(lon).toFixed(2)}${extra ? '_' + extra : ''}`;
}

async function getCacheEntryAsync(key, ttlMs = CACHE_TTL_MS) {
  const mem = memoryCache.get(key);
  if (mem && mem.data) {
    return { ts: mem.ts, data: mem.data, stale: Date.now() - mem.ts >= ttlMs };
  }
  const fromIdb = await idbGetEntry(key);
  if (fromIdb && fromIdb.data) {
    memoryCache.set(key, { ts: fromIdb.ts, data: fromIdb.data });
    return { ts: fromIdb.ts, data: fromIdb.data, stale: Date.now() - fromIdb.ts >= ttlMs };
  }
  return null;
}

async function getCachedAsync(key) {
  const mem = memoryCache.get(key);
  if (mem && Date.now() - mem.ts < CACHE_TTL_MS) return mem.data;
  const fromIdb = await idbGet(key, CACHE_TTL_MS);
  if (fromIdb) {
    memoryCache.set(key, { ts: Date.now(), data: fromIdb });
    return fromIdb;
  }
  return null;
}

function setCached(key, data) {
  const entry = { ts: Date.now(), data };
  memoryCache.set(key, entry);
  idbSet(key, data).catch(() => {});
}

async function fetchJsonWithRetry(url, timeoutMs = 8000, retries = 1) {
  const effectiveTimeout = Math.min(Math.max(1500, safeNum(timeoutMs, 8000)), 8000);
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) {
        const httpErr = new Error(`HTTP ${res.status}`);
        httpErr.status = res.status;
        throw httpErr;
      }
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err?.status === 429) {
        throw err;
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error('Network error');
}

function seededRandom(seed) {
  let s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Computes realistic synthetic elevation if elevation API is unavailable.
 */
export function estimateFallbackElevation(lat, lon) {
  const preset = PRESET_LOCATIONS.find(
    (p) => Math.abs(p.latitude - lat) < 0.08 && Math.abs(p.longitude - lon) < 0.08
  );
  if (preset) return preset.elevation;

  // Approximate Anatolian / Alpine / Coastal terrain heuristics
  let base = 40;
  if (lat > 37 && lat < 41.5 && lon > 29 && lon < 44) {
    // Inland Anatolia rises eastward
    const eastFactor = clamp((lon - 28) / 16, 0, 1);
    const coastalDist = Math.min(Math.abs(lat - 41.1), Math.abs(lat - 36.8));
    base = 120 + eastFactor * 1450 + clamp(coastalDist * 260, 0, 500);
  } else if (lat > 45.5 && lat < 47.8 && lon > 6 && lon < 16) {
    base = 850 + Math.abs(Math.sin(lat * 4 + lon * 3)) * 1200;
  } else {
    base = 40 + Math.abs(Math.sin(lat * 3.1 + lon * 2.7)) * 420;
  }
  return Math.round(clamp(base, 0, 4200));
}

/**
 * Deterministic Physics Fallback Motor.
 * Produces 504 hourly steps (7 past days + 14 forecast days) for ECMWF, GFS, and ICON
 * consistent with latitude, longitude, elevation, and calendar day-of-year.
 */
export function generatePhysicsFallbackBundle(lat, lon, elevationOverride = null) {
  const elev = elevationOverride !== null && Number.isFinite(Number(elevationOverride))
    ? Number(elevationOverride)
    : estimateFallbackElevation(lat, lon);

  const now = new Date();
  // Align start to 7 days ago 00:00 local-ish
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 0, 0, 0, 0);
  const totalHours = 21 * 24; // 504 hours
  const times = [];

  const dayOfYear = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);
  // Seasonal phase: coldest around Jan 20 (day 20), warmest around July 22 (day 203)
  const seasonCos = Math.cos(((dayOfYear - 203) / 365) * Math.PI * 2);
  const absLat = Math.abs(lat);
  const seaLevelMeanTemp = 26 - absLat * 0.48 + seasonCos * (7 + absLat * 0.16);
  const elevAdjustedMean = seaLevelMeanTemp - (elev / 1000) * 6.4;

  // Continentality: higher diurnal & storm amplitude away from coasts
  const isColdSeason = elevAdjustedMean < 6;
  const seedBase = Math.round(lat * 100) * 31 + Math.round(lon * 100) * 17 + dayOfYear;

  const modelData = {};
  MODELS.forEach((m) => {
    modelData[m.key] = {};
    HOURLY_VARS.forEach((v) => {
      modelData[m.key][v] = new Array(totalHours);
    });
  });

  const aq = {
    time: times,
    pm10: new Array(totalHours),
    pm2_5: new Array(totalHours),
    european_aqi: new Array(totalHours),
    ozone: new Array(totalHours),
    nitrogen_dioxide: new Array(totalHours)
  };

  for (let i = 0; i < totalHours; i++) {
    const t = new Date(start.getTime() + i * 3600000);
    const iso = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}T${String(t.getHours()).padStart(2, '0')}:00`;
    times.push(iso);

    const hour = t.getHours();
    // Synoptic Rossby wave (pressure & frontal passage every ~96h)
    const wave1 = Math.sin((i / 96) * Math.PI * 2 + seededRandom(seedBase) * 6.28);
    const wave2 = Math.cos((i / 54) * Math.PI * 2 + seededRandom(seedBase + 3) * 6.28);
    const frontalTrough = clamp((-wave1 * 0.65 - wave2 * 0.35), -1, 1); // >0.25 => cyclone/trough

    // Surface pressure corrected for elevation using barometric formula
    const mslp = 1014 - frontalTrough * 16 + wave2 * 4;
    const surfPress = mslp * Math.pow(1 - (0.0065 * elev) / 288.15, 5.255);

    // Diurnal temperature cycle (min at 05:30, max at 14:30)
    const diurnal = -Math.cos(((hour - 5.5) / 24) * Math.PI * 2);
    const cloudBaseFrac = clamp(0.32 + frontalTrough * 0.48 + 0.12 * Math.sin(i * 0.25), 0.04, 0.98);
    const diurnalAmp = (4.8 - cloudBaseFrac * 2.6) * (1 + clamp(elev / 2500, 0, 0.5));
    const baseTemp = elevAdjustedMean - frontalTrough * 4.2 + diurnal * diurnalAmp;

    // Solar radiation
    const solarAngle = Math.sin(((hour - 6) / 12) * Math.PI);
    const clearSkyRad = hour >= 6 && hour <= 19 && solarAngle > 0
      ? solarAngle * (620 + 280 * Math.max(0, seasonCos))
      : 0;
    const swRad = clearSkyRad * (1 - 0.72 * Math.pow(cloudBaseFrac, 1.4));
    const uv = clamp((swRad / 950) * (7.5 + 2.5 * seasonCos), 0, 11);

    // Moisture & clouds
    const baseRh = clamp(62 + frontalTrough * 26 - diurnal * 14, 24, 98);
    const dewPt = baseTemp - ((100 - baseRh) / 5);
    const lowCloud = clamp(cloudBaseFrac * 100 * (0.7 + 0.3 * Math.sin(i * 0.17)), 0, 100);
    const midCloud = clamp(cloudBaseFrac * 92 * (0.65 + 0.35 * Math.cos(i * 0.11)), 0, 100);
    const highCloud = clamp((cloudBaseFrac * 80 + 18) * (0.6 + 0.4 * Math.sin(i * 0.07)), 0, 100);
    const totalCloud = clamp(Math.max(lowCloud, midCloud * 0.9, highCloud * 0.65), 0, 100);

    // Precipitation triggered by frontal trough & high RH
    const stormActive = frontalTrough > 0.22 && baseRh > 70;
    const precipRate = stormActive
      ? clamp((frontalTrough - 0.20) * 5.2 * (0.55 + 0.75 * seededRandom(seedBase + i)), 0, 12)
      : 0;

    // Winds
    const wind10 = clamp(9 + Math.max(0, frontalTrough) * 24 + diurnal * 4 + seededRandom(seedBase + i * 2) * 5, 2, 78);
    const gust10 = wind10 * (1.42 + 0.28 * Math.max(0, frontalTrough));
    const windDir = (210 + frontalTrough * 95 + Math.sin(i * 0.06) * 45 + 360) % 360;

    // Upper levels
    const t850 = seaLevelMeanTemp - frontalTrough * 5.0 - 8.8;
    const t700 = t850 - 9.4;
    const t500 = t700 - 15.8;
    const z850 = 1460 - frontalTrough * 85 + seaLevelMeanTemp * 2.2;
    const z500 = 5520 - frontalTrough * 190 + seaLevelMeanTemp * 6.5;
    const fzLevel = clamp(elev + Math.max(0, baseTemp) * 154, 0, 4800);

    // Snow vs rain approximation for raw model feed
    const isSnow = baseTemp <= 1.2;
    const rainVal = isSnow ? 0 : precipRate;
    const snowVal = isSnow ? precipRate * 0.95 : 0;
    const baseSnowDepth = isColdSeason && elev > 700 ? clamp(0.08 + frontalTrough * 0.05, 0, 0.45) : 0;

    const capeVal = !isColdSeason && frontalTrough > 0.1 ? clamp(frontalTrough * 950 + diurnal * 220, 0, 1800) : clamp(frontalTrough * 90, 0, 220);

    // Generate slight realistic divergence per NWP model
    MODELS.forEach((m, mIdx) => {
      const nwpDrift = (i > 168 ? (i - 168) / 336 : 0); // grows with forecast lead time
      const biasT = (mIdx - 1) * (0.45 + nwpDrift * 1.6) * Math.sin(i * 0.08 + mIdx);
      const biasP = (1 + (mIdx - 1) * 0.18 * Math.cos(i * 0.09 + mIdx));
      const biasW = (1 + (mIdx - 1) * 0.12 * Math.sin(i * 0.05 + mIdx));

      const md = modelData[m.key];
      const tempM = Number((baseTemp + biasT).toFixed(2));
      const rhM = clamp(baseRh + (mIdx - 1) * 4 * Math.cos(i * 0.12), 15, 100);
      const pM = Number(clamp(precipRate * biasP, 0, 25).toFixed(2));
      const wM = Number(clamp(wind10 * biasW, 1, 110).toFixed(1));

      md.temperature_2m[i] = tempM;
      md.relative_humidity_2m[i] = Math.round(rhM);
      md.dew_point_2m[i] = Number((tempM - (100 - rhM) / 5).toFixed(2));
      md.apparent_temperature[i] = Number((tempM - wM * 0.14 + (swRad / 450)).toFixed(2));
      md.precipitation[i] = pM;
      md.rain[i] = tempM > 1.2 ? pM : 0;
      md.showers[i] = capeVal > 300 ? Number((pM * 0.4).toFixed(2)) : 0;
      md.snowfall[i] = tempM <= 1.2 ? Number((pM * 0.85).toFixed(2)) : 0;
      md.snow_depth[i] = Number((baseSnowDepth + (tempM <= 0 ? pM * 0.008 : 0)).toFixed(3));
      md.freezing_level_height[i] = Math.round(clamp(fzLevel + biasT * 140, 0, 5000));
      md.surface_pressure[i] = Number((surfPress + (mIdx - 1) * 1.1).toFixed(1));
      md.pressure_msl[i] = Number((mslp + (mIdx - 1) * 1.1).toFixed(1));
      md.cloud_cover[i] = Math.round(totalCloud);
      md.cloud_cover_low[i] = Math.round(lowCloud);
      md.cloud_cover_mid[i] = Math.round(midCloud);
      md.cloud_cover_high[i] = Math.round(highCloud);
      md.visibility[i] = Math.round(clamp(24000 - (rhM > 85 ? (rhM - 85) * 1200 : 0) - pM * 1800, 350, 24140));
      md.wind_speed_10m[i] = wM;
      md.wind_speed_80m[i] = Number((wM * 1.28).toFixed(1));
      md.wind_speed_120m[i] = Number((wM * 1.41).toFixed(1));
      md.wind_direction_10m[i] = Math.round((windDir + (mIdx - 1) * 12 + 360) % 360);
      md.wind_gusts_10m[i] = Number((gust10 * biasW).toFixed(1));
      md.cape[i] = Math.round(capeVal);
      md.convective_inhibition[i] = capeVal > 300 ? -22 : -75;
      md.shortwave_radiation[i] = Math.round(swRad);
      md.uv_index[i] = Number(uv.toFixed(1));
      md.soil_moisture_0_to_1cm[i] = Number(clamp(0.18 + frontalTrough * 0.14 + pM * 0.02, 0.06, 0.48).toFixed(3));
      md.temperature_1000hPa[i] = Number((seaLevelMeanTemp - frontalTrough * 4.2 + diurnal * 1.4 + biasT * 0.9).toFixed(2));
      md.temperature_925hPa[i] = Number((t850 + 4.4 + biasT * 0.8).toFixed(2));
      md.temperature_850hPa[i] = Number((t850 + biasT * 0.7).toFixed(2));
      md.temperature_700hPa[i] = Number((t700 + biasT * 0.6).toFixed(2));
      md.temperature_500hPa[i] = Number((t500 + biasT * 0.5).toFixed(2));
      md.relative_humidity_925hPa[i] = Math.round(clamp(rhM * 0.95, 15, 100));
      md.relative_humidity_850hPa[i] = Math.round(clamp(rhM * 0.92, 15, 100));
      md.relative_humidity_700hPa[i] = Math.round(clamp(rhM * 0.78, 10, 100));
      md.wind_speed_925hPa[i] = Number((wM * 1.48 + 4).toFixed(1));
      md.wind_speed_850hPa[i] = Number((wM * 1.85 + 8).toFixed(1));
      md.wind_speed_500hPa[i] = Number((wM * 2.9 + 22).toFixed(1));
      md.wind_direction_850hPa[i] = Math.round((windDir + 22 + (mIdx - 1) * 10 + 360) % 360);
      md.wind_direction_500hPa[i] = Math.round((windDir + 42 + (mIdx - 1) * 8 + 360) % 360);
      md.geopotential_height_1000hPa[i] = Math.round(115 - frontalTrough * 65);
      md.geopotential_height_925hPa[i] = Math.round(765 - frontalTrough * 75);
      md.geopotential_height_850hPa[i] = Math.round(z850);
      md.geopotential_height_700hPa[i] = Math.round((z850 + z500) * 0.44);
      md.geopotential_height_500hPa[i] = Math.round(z500);
    });

    const inversionFactor = clamp((t850 - baseTemp) > 0 ? 1.45 : 1.0, 1.0, 1.8);
    aq.pm10[i] = Number(clamp((18 + (1 - wind10 / 60) * 28) * inversionFactor, 5, 180).toFixed(1));
    aq.pm2_5[i] = Number((aq.pm10[i] * 0.58).toFixed(1));
    aq.european_aqi[i] = Math.round(clamp(aq.pm2_5[i] * 1.9, 10, 160));
    aq.ozone[i] = Math.round(clamp(45 + swRad * 0.04, 20, 140));
    aq.nitrogen_dioxide[i] = Number(clamp(16 * inversionFactor, 4, 90).toFixed(1));
  }

  return {
    latitude: lat,
    longitude: lon,
    elevation: elev,
    timezone: 'auto',
    utcOffsetSeconds: Math.round(lon / 15) * 3600,
    times,
    models: modelData,
    airQuality: aq,
    hindcast: null,
    ensembleSpread: null,
    nwpRunCycle: getActiveNWPRunCycle(),
    sourceMode: 'physics-fallback',
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Normalizes Open-Meteo multi-model response into { ecmwf, gfs, icon }
 * and fills sparse model fields (e.g., ECMWF freezing_level_height / visibility)
 * using cross-model values or hydrostatic physics so zero NaN/null remain.
 */
function parsePreviousRunsHindcast(prevJson, times) {
  const h = prevJson?.hourly;
  if (!h || !Array.isArray(h.time) || h.time.length === 0) return null;
  const timeMap = new Map();
  h.time.forEach((t, idx) => timeMap.set(t, idx));

  const out = {};
  MODELS.forEach((m) => {
    const tCur = h[`temperature_2m_${m.id}`] || h.temperature_2m;
    const tPrev = h[`temperature_2m_previous_day1_${m.id}`] || h.temperature_2m_previous_day1;
    const pCur = h[`surface_pressure_${m.id}`] || h.surface_pressure;
    const pPrev = h[`surface_pressure_previous_day1_${m.id}`] || h.surface_pressure_previous_day1;
    const wCur = h[`wind_speed_10m_${m.id}`] || h.wind_speed_10m;
    const wPrev = h[`wind_speed_10m_previous_day1_${m.id}`] || h.wind_speed_10m_previous_day1;
    const prCur = h[`precipitation_${m.id}`] || h.precipitation;
    const prPrev = h[`precipitation_previous_day1_${m.id}`] || h.precipitation_previous_day1;

    out[m.key] = {
      tempCur: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && tCur?.[idx] != null ? Number(tCur[idx]) : null; }),
      tempPrev1: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && tPrev?.[idx] != null ? Number(tPrev[idx]) : null; }),
      pressCur: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && pCur?.[idx] != null ? Number(pCur[idx]) : null; }),
      pressPrev1: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && pPrev?.[idx] != null ? Number(pPrev[idx]) : null; }),
      windCur: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && wCur?.[idx] != null ? Number(wCur[idx]) : null; }),
      windPrev1: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && wPrev?.[idx] != null ? Number(wPrev[idx]) : null; }),
      precipCur: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && prCur?.[idx] != null ? Number(prCur[idx]) : null; }),
      precipPrev1: times.map((t) => { const idx = timeMap.get(t); return idx !== undefined && prPrev?.[idx] != null ? Number(prPrev[idx]) : null; })
    };
  });
  return out;
}

function parseEnsembleSpread(ensJson, times) {
  const h = ensJson?.hourly;
  if (!h || !Array.isArray(h.time) || h.time.length === 0) return null;

  const keys = Object.keys(h);
  const tMemberKeys = keys.filter((k) => k.startsWith('temperature_2m_member'));
  const pMemberKeys = keys.filter((k) => k.startsWith('precipitation_member'));
  const sMemberKeys = keys.filter((k) => k.startsWith('snowfall_member'));
  const wMemberKeys = keys.filter((k) => k.startsWith('wind_speed_10m_member'));

  if (tMemberKeys.length < 4) return null;

  const timeMap = new Map();
  h.time.forEach((t, idx) => timeMap.set(t, idx));

  const quantile = (sorted, q) => {
    if (!sorted.length) return 0;
    const pos = clamp(q, 0, 1) * (sorted.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  };
  const stdDev = (arr) => {
    if (arr.length < 2) return 0;
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
  };

  const len = times.length;
  const tempP10 = new Array(len).fill(null);
  const tempP50 = new Array(len).fill(null);
  const tempP90 = new Array(len).fill(null);
  const tempSpread = new Array(len).fill(null);
  const precipProbPct = new Array(len).fill(null);
  const precipP10 = new Array(len).fill(null);
  const precipP50 = new Array(len).fill(null);
  const precipP90 = new Array(len).fill(null);
  const precipSpread = new Array(len).fill(null);
  const snowP10 = new Array(len).fill(null);
  const snowP50 = new Array(len).fill(null);
  const snowP90 = new Array(len).fill(null);
  const windSpread = new Array(len).fill(null);

  for (let i = 0; i < len; i++) {
    const idx = timeMap.get(times[i]);
    if (idx === undefined) continue;

    const tVals = tMemberKeys.map((k) => h[k]?.[idx]).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number).sort((a, b) => a - b);
    if (tVals.length >= 4) {
      tempP10[i] = Number(quantile(tVals, 0.1).toFixed(2));
      tempP50[i] = Number(quantile(tVals, 0.5).toFixed(2));
      tempP90[i] = Number(quantile(tVals, 0.9).toFixed(2));
      tempSpread[i] = Number(stdDev(tVals).toFixed(2));
    }

    const pVals = pMemberKeys.map((k) => h[k]?.[idx]).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number).sort((a, b) => a - b);
    if (pVals.length >= 4) {
      const wetCount = pVals.filter((v) => v >= 0.1).length;
      precipProbPct[i] = Math.round((wetCount / pVals.length) * 100);
      precipP10[i] = Number(quantile(pVals, 0.1).toFixed(2));
      precipP50[i] = Number(quantile(pVals, 0.5).toFixed(2));
      precipP90[i] = Number(quantile(pVals, 0.9).toFixed(2));
      precipSpread[i] = Number(stdDev(pVals).toFixed(2));
    }

    const sVals = sMemberKeys.map((k) => h[k]?.[idx]).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number).sort((a, b) => a - b);
    if (sVals.length >= 4) {
      snowP10[i] = Number(quantile(sVals, 0.1).toFixed(2));
      snowP50[i] = Number(quantile(sVals, 0.5).toFixed(2));
      snowP90[i] = Number(quantile(sVals, 0.9).toFixed(2));
    }

    const wVals = wMemberKeys.map((k) => h[k]?.[idx]).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
    if (wVals.length >= 4) {
      windSpread[i] = Number(stdDev(wVals).toFixed(2));
    }
  }

  return {
    sourceMode: 'live-ensemble',
    memberCount: tMemberKeys.length,
    tempP10,
    tempP50,
    tempP90,
    tempSpread,
    precipProbPct,
    precipP10,
    precipP50,
    precipP90,
    precipSpread,
    snowP10,
    snowP50,
    snowP90,
    windSpread
  };
}

function normalizeMultiModelResponse(forecastJson, aqJson, prevRunsJson, ensJson, lat, lon) {
  const hourly = forecastJson.hourly || {};
  const current = forecastJson.current || {};
  const times = hourly.time || [];
  const len = times.length;
  const elev = safeNum(forecastJson.elevation, estimateFallbackElevation(lat, lon));
  const curMslFallback = Number.isFinite(Number(current.pressure_msl)) ? Number(current.pressure_msl) : null;

  const models = {};
  MODELS.forEach((m) => {
    models[m.key] = {};
    HOURLY_VARS.forEach((v) => {
      const rawArr = hourly[`${v}_${m.id}`] || hourly[v] || null;
      models[m.key][v] = new Array(len);
      for (let i = 0; i < len; i++) {
        models[m.key][v][i] = rawArr && rawArr[i] !== null && rawArr[i] !== undefined
          ? Number(rawArr[i])
          : null;
      }
    });
  });

  // Cross-fill & physics-fill any null entries per timestep
  for (let i = 0; i < len; i++) {
    HOURLY_VARS.forEach((v) => {
      const valid = [];
      MODELS.forEach((m) => {
        const val = models[m.key][v][i];
        if (val !== null && Number.isFinite(val)) valid.push(val);
      });
      const crossMean = valid.length > 0
        ? valid.reduce((a, b) => a + b, 0) / valid.length
        : null;

      MODELS.forEach((m) => {
        if (models[m.key][v][i] === null || !Number.isFinite(models[m.key][v][i])) {
          if (crossMean !== null) {
            models[m.key][v][i] = Number(crossMean.toFixed(3));
          } else {
            const t2 = models[m.key].temperature_2m[i] ?? 8;
            const t850 = models[m.key].temperature_850hPa[i] ?? (t2 - 6);
            const t700 = models[m.key].temperature_700hPa[i] ?? (t850 - 9);
            const w10 = models[m.key].wind_speed_10m[i] ?? 10;
            const wd10 = models[m.key].wind_direction_10m[i] ?? 220;
            const rh850 = models[m.key].relative_humidity_850hPa[i] ?? 65;
            const z850 = models[m.key].geopotential_height_850hPa[i] ?? 1450;
            const z500 = models[m.key].geopotential_height_500hPa[i] ?? 5500;
            const sw = models[m.key].shortwave_radiation[i] ?? 0;
            if (v === 'pressure_msl') {
              const sp = models[m.key].surface_pressure[i] ?? 1005;
              const tk = (Number.isFinite(t2) ? t2 : 12) + 0.0065 * Math.max(0, elev) + 273.15;
              const computedMsl = Number(clamp(sp * Math.pow(Math.max(0.4, 1 - (0.0065 * Math.max(0, elev)) / tk), -5.257), 920, 1065).toFixed(1));
              models[m.key][v][i] = Number.isFinite(curMslFallback) ? curMslFallback : computedMsl;
            } else if (v === 'freezing_level_height') {
              models[m.key][v][i] = Math.round(clamp(elev + Math.max(0, t2) * 154, 0, 5000));
            } else if (v === 'visibility') {
              models[m.key][v][i] = 18000;
            } else if (v === 'uv_index') {
              models[m.key][v][i] = Number(clamp(sw / 110, 0, 11).toFixed(1));
            } else if (v === 'wind_speed_80m') {
              models[m.key][v][i] = Number((w10 * 1.28).toFixed(1));
            } else if (v === 'wind_speed_120m') {
              models[m.key][v][i] = Number((w10 * 1.40).toFixed(1));
            } else if (v === 'wind_speed_925hPa') {
              models[m.key][v][i] = Number((w10 * 1.48).toFixed(1));
            } else if (v === 'wind_direction_850hPa') {
              models[m.key][v][i] = Math.round((wd10 + 22) % 360);
            } else if (v === 'wind_direction_500hPa') {
              models[m.key][v][i] = Math.round((wd10 + 42) % 360);
            } else if (v === 'soil_moisture_0_to_1cm') {
              models[m.key][v][i] = 0.24;
            } else if (v === 'temperature_1000hPa') {
              models[m.key][v][i] = Number((t2 + elev * 0.0065).toFixed(2));
            } else if (v === 'temperature_925hPa') {
              models[m.key][v][i] = Number(((t2 + t850) * 0.5).toFixed(2));
            } else if (v === 'temperature_850hPa') {
              models[m.key][v][i] = t850;
            } else if (v === 'temperature_700hPa') {
              models[m.key][v][i] = t700;
            } else if (v === 'relative_humidity_925hPa') {
              models[m.key][v][i] = Math.round(clamp(rh850 * 1.03, 15, 100));
            } else if (v === 'relative_humidity_700hPa') {
              models[m.key][v][i] = Math.round(clamp(rh850 * 0.82, 10, 100));
            } else if (v === 'geopotential_height_1000hPa') {
              models[m.key][v][i] = 115;
            } else if (v === 'geopotential_height_925hPa') {
              models[m.key][v][i] = 765;
            } else if (v === 'geopotential_height_700hPa') {
              models[m.key][v][i] = Math.round((z850 + z500) * 0.44);
            } else if (v === 'convective_inhibition') {
              models[m.key][v][i] = -35;
            } else {
              models[m.key][v][i] = 0;
            }
          }
        }
      });
    });
  }

  // Align Air Quality array by timestamp
  const aqHourly = aqJson?.hourly || {};
  const aqTimeMap = new Map();
  if (Array.isArray(aqHourly.time)) {
    aqHourly.time.forEach((t, idx) => aqTimeMap.set(t, idx));
  }
  const airQuality = {
    time: times,
    pm10: new Array(len),
    pm2_5: new Array(len),
    european_aqi: new Array(len),
    ozone: new Array(len),
    nitrogen_dioxide: new Array(len)
  };
  for (let i = 0; i < len; i++) {
    const idx = aqTimeMap.get(times[i]);
    airQuality.pm10[i] = idx !== undefined && aqHourly.pm10?.[idx] != null ? aqHourly.pm10[idx] : 18;
    airQuality.pm2_5[i] = idx !== undefined && aqHourly.pm2_5?.[idx] != null ? aqHourly.pm2_5[idx] : 10;
    airQuality.european_aqi[i] = idx !== undefined && aqHourly.european_aqi?.[idx] != null ? aqHourly.european_aqi[idx] : 24;
    airQuality.ozone[i] = idx !== undefined && aqHourly.ozone?.[idx] != null ? aqHourly.ozone[idx] : 58;
    airQuality.nitrogen_dioxide[i] = idx !== undefined && aqHourly.nitrogen_dioxide?.[idx] != null ? aqHourly.nitrogen_dioxide[idx] : 14;
  }

  const hindcast = parsePreviousRunsHindcast(prevRunsJson, times);
  const ensembleSpread = parseEnsembleSpread(ensJson, times);

  return {
    latitude: safeNum(forecastJson.latitude, lat),
    longitude: safeNum(forecastJson.longitude, lon),
    elevation: elev,
    timezone: forecastJson.timezone || 'auto',
    utcOffsetSeconds: safeNum(forecastJson.utc_offset_seconds, 0),
    times,
    models,
    airQuality,
    hindcast,
    ensembleSpread,
    nwpRunCycle: getActiveNWPRunCycle(),
    gridResolutionLabel: 'ECMWF ~9 km / ICON ~7 km',
    sourceMode: 'live-api',
    fetchedAt: new Date().toISOString()
  };
}

export async function fetchMetNoBackupBundle(lat, lon, elevationHint = null) {
  const metNoUrl = `${ENDPOINTS.metNo}?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}`;
  let json = null;

  const bridge = typeof window !== 'undefined' ? window.AndroidNativeBridge : null;
  if (bridge && typeof bridge.fetchTextNative === 'function') {
    try {
      const raw = bridge.fetchTextNative(metNoUrl);
      if (raw && raw.trim().startsWith('{')) {
        json = JSON.parse(raw);
      }
    } catch {
      json = null;
    }
  }

  if (!json) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(metNoUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`MET.no HTTP ${res.status}`);
      json = await res.json();
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  const tsList = json?.properties?.timeseries;
  if (!Array.isArray(tsList) || tsList.length < 4) {
    throw new Error('MET.no timeseries empty');
  }

  const geomElev = Number(json?.geometry?.coordinates?.[2]);
  const elev = Number.isFinite(geomElev)
    ? geomElev
    : safeNum(elevationHint, estimateFallbackElevation(lat, lon));

  const times = [];
  const hourly = {};
  HOURLY_VARS.forEach((v) => {
    hourly[v] = [];
  });
  hourly.precipitation_probability = [];

  for (let i = 0; i < Math.min(168, tsList.length); i++) {
    const step = tsList[i];
    const det = step?.data?.instant?.details || {};
    const n1 = step?.data?.next_1_hours?.details || step?.data?.next_6_hours?.details || {};

    const t2 = safeNum(det.air_temperature, 8);
    const rh = clamp(safeNum(det.relative_humidity, 70), 5, 100);
    const press = safeNum(det.air_pressure_at_sea_level, 1013);
    const windKmh = Number((safeNum(det.wind_speed, 3) * 3.6).toFixed(1));
    const windDir = Math.round(safeNum(det.wind_from_direction, 220));
    const gustKmh = Number((safeNum(det.wind_speed_of_gust, (windKmh / 3.6) * 1.45) * 3.6).toFixed(1));
    const precip = Math.max(0, safeNum(n1.precipitation_amount, 0));
    const snow = t2 <= 1.2 && precip > 0 ? Number((precip * 0.85).toFixed(2)) : 0;
    const dew = Number((t2 - (100 - rh) / 5).toFixed(1));
    const cTot = clamp(safeNum(det.cloud_area_fraction, 45), 0, 100);
    const cLow = clamp(safeNum(det.cloud_area_fraction_low, cTot * 0.55), 0, 100);
    const cMid = clamp(safeNum(det.cloud_area_fraction_medium, cTot * 0.45), 0, 100);
    const cHigh = clamp(safeNum(det.cloud_area_fraction_high, cTot * 0.35), 0, 100);
    const uv = clamp(safeNum(det.ultraviolet_index_clear_sky, 0), 0, 12);

    times.push(String(step.time).slice(0, 16));
    hourly.temperature_2m.push(t2);
    hourly.relative_humidity_2m.push(rh);
    hourly.dew_point_2m.push(dew);
    hourly.apparent_temperature.push(Number((t2 - windKmh * 0.08).toFixed(1)));
    hourly.precipitation.push(precip);
    hourly.rain.push(t2 > 1.2 ? precip : 0);
    hourly.showers.push(0);
    hourly.snowfall.push(snow);
    hourly.snow_depth.push(snow > 0 ? Number((snow * 0.6).toFixed(2)) : 0);
    hourly.freezing_level_height.push(Math.round(clamp(elev + Math.max(0, t2) * 154, 0, 5000)));
    hourly.surface_pressure.push(Number((press - elev * 0.11).toFixed(1)));
    hourly.pressure_msl.push(Number(press.toFixed(1)));
    hourly.cloud_cover.push(cTot);
    hourly.cloud_cover_low.push(cLow);
    hourly.cloud_cover_mid.push(cMid);
    hourly.cloud_cover_high.push(cHigh);
    hourly.visibility.push(precip > 1 ? 6500 : cLow > 80 ? 11000 : 18000);
    hourly.wind_speed_10m.push(windKmh);
    hourly.wind_speed_80m.push(Number((windKmh * 1.28).toFixed(1)));
    hourly.wind_speed_120m.push(Number((windKmh * 1.4).toFixed(1)));
    hourly.wind_direction_10m.push(windDir);
    hourly.wind_gusts_10m.push(gustKmh);
    hourly.cape.push(0);
    hourly.convective_inhibition.push(-35);
    hourly.shortwave_radiation.push(Math.round(uv * 110));
    hourly.uv_index.push(uv);
    hourly.soil_moisture_0_to_1cm.push(0.24);
    hourly.temperature_1000hPa.push(Number((t2 + elev * 0.0065).toFixed(2)));
    hourly.temperature_925hPa.push(Number((t2 - 3.5).toFixed(2)));
    hourly.temperature_850hPa.push(Number((t2 - 6.5).toFixed(2)));
    hourly.temperature_700hPa.push(Number((t2 - 15.5).toFixed(2)));
    hourly.temperature_500hPa.push(Number((t2 - 31.0).toFixed(2)));
    hourly.relative_humidity_925hPa.push(Math.round(clamp(rh * 1.02, 15, 100)));
    hourly.relative_humidity_850hPa.push(Math.round(clamp(rh * 0.88, 15, 100)));
    hourly.relative_humidity_700hPa.push(Math.round(clamp(rh * 0.72, 10, 100)));
    hourly.wind_speed_925hPa.push(Number((windKmh * 1.45).toFixed(1)));
    hourly.wind_speed_850hPa.push(Number((windKmh * 1.75).toFixed(1)));
    hourly.wind_speed_500hPa.push(Number((windKmh * 2.65).toFixed(1)));
    hourly.wind_direction_850hPa.push((windDir + 22) % 360);
    hourly.wind_direction_500hPa.push((windDir + 42) % 360);
    hourly.geopotential_height_1000hPa.push(115);
    hourly.geopotential_height_925hPa.push(765);
    hourly.geopotential_height_850hPa.push(1450);
    hourly.geopotential_height_700hPa.push(3000);
    hourly.geopotential_height_500hPa.push(5500);
    hourly.precipitation_probability.push(precip > 0.2 ? clamp(Math.round(45 + precip * 14), 45, 95) : clamp(Math.round(cLow * 0.25), 5, 35));
  }

  const fakeForecast = {
    latitude: lat,
    longitude: lon,
    elevation: elev,
    hourly: { time: times, ...hourly }
  };
  const bundle = normalizeMultiModelResponse(fakeForecast, null, null, null, lat, lon);
  bundle.sourceMode = 'metno-backup';
  bundle.gridResolutionLabel = 'MET Norway Backup (2.5 km / 10 km)';
  return bundle;
}

/**
 * Fetches live multi-model forecast (ECMWF, GFS, ICON) + Air Quality + 72h Hindcast + Ensemble API,
 * using IndexedDB stale-while-revalidate + 6000ms AbortController timeout + MET Norway backup + offline cache preservation.
 */
export async function fetchMultiModelWeather(
  lat,
  lon,
  { forceRefresh = false, elevationHint = null, onRevalidated = null, mode = 'standard' } = {}
) {
  const isExpert = mode === 'expert';
  const expertKey = cacheKey('mm_forecast', lat, lon);
  const stdKey = cacheKey('mm_std_v1', lat, lon);

  // If full expert bundle is already in IndexedDB, promote from cache with 0 network overhead
  const expertEntry = !forceRefresh ? await getCacheEntryAsync(expertKey, CACHE_TTL_MS) : null;
  if (expertEntry?.data && !expertEntry.stale) {
    return {
      ...expertEntry.data,
      detailLevel: 'expert',
      gridResolutionLabel: expertEntry.data.gridResolutionLabel || 'ECMWF ~9 km / ICON ~7 km',
      sourceMode: expertEntry.data.sourceMode === 'physics-fallback' ? 'physics-fallback' : 'cached-api',
      cacheTimestamp: expertEntry.ts,
      fromCache: true
    };
  }

  const activeKey = isExpert ? expertKey : stdKey;
  const cacheEntry = isExpert
    ? expertEntry
    : (!forceRefresh ? await getCacheEntryAsync(stdKey, CACHE_TTL_MS) : null);

  const latStr = String(Number(lat).toFixed(4));
  const lonStr = String(Number(lon).toFixed(4));

  const params = new URLSearchParams(
    isExpert
      ? {
          latitude: latStr,
          longitude: lonStr,
          current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure,pressure_msl',
          hourly: HOURLY_VARS.join(','),
          models: MODELS.map((m) => m.id).join(','),
          past_days: '3',
          forecast_days: '14',
          timezone: 'auto'
        }
      : {
          latitude: latStr,
          longitude: lonStr,
          current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure,pressure_msl',
          hourly: STANDARD_HOURLY_VARS.join(','),
          past_days: '1',
          forecast_days: '10',
          timezone: 'auto'
        }
  );

  const aqParams = new URLSearchParams({
    latitude: latStr,
    longitude: lonStr,
    hourly: 'pm10,pm2_5,european_aqi,ozone,nitrogen_dioxide',
    past_days: '1',
    forecast_days: isExpert ? '5' : '2',
    timezone: 'auto'
  });

  const fetchLiveBundle = async () => {
    let forecastRes;
    let aqRes;
    let prevRes = { status: 'rejected' };
    let ensRes = { status: 'rejected' };

    if (isExpert) {
      const prevParams = new URLSearchParams({
        latitude: latStr,
        longitude: lonStr,
        hourly: 'temperature_2m,temperature_2m_previous_day1,surface_pressure,surface_pressure_previous_day1,wind_speed_10m,wind_speed_10m_previous_day1,precipitation,precipitation_previous_day1',
        models: MODELS.map((m) => m.id).join(','),
        past_days: '3',
        forecast_days: '1',
        timezone: 'auto'
      });

      const ensParams = new URLSearchParams({
        latitude: latStr,
        longitude: lonStr,
        hourly: 'temperature_2m,precipitation,snowfall',
        models: 'gfs_seamless',
        forecast_days: '5',
        timezone: 'auto'
      });

      [forecastRes, aqRes, prevRes, ensRes] = await Promise.allSettled([
        fetchJsonWithRetry(`${ENDPOINTS.forecast}?${params.toString()}`, 8000, 1),
        fetchJsonWithRetry(`${ENDPOINTS.airQuality}?${aqParams.toString()}`, 8000, 0),
        fetchJsonWithRetry(`${ENDPOINTS.previousRuns}?${prevParams.toString()}`, 8000, 0),
        fetchJsonWithRetry(`${ENDPOINTS.ensemble}?${ensParams.toString()}`, 8000, 0)
      ]);
    } else {
      // Standard mode: lightweight basic forecast + air quality only (lazy heavy calls deferred)
      [forecastRes, aqRes] = await Promise.allSettled([
        fetchJsonWithRetry(`${ENDPOINTS.forecast}?${params.toString()}`, 8000, 1),
        fetchJsonWithRetry(`${ENDPOINTS.airQuality}?${aqParams.toString()}`, 8000, 0)
      ]);
    }

    if (forecastRes.status !== 'fulfilled' || !forecastRes.value?.hourly?.time?.length) {
      const err = forecastRes.status === 'rejected' ? forecastRes.reason : new Error('Forecast API unavailable');
      throw err;
    }

    const aqData = aqRes.status === 'fulfilled' ? aqRes.value : null;
    const prevData = prevRes.status === 'fulfilled' ? prevRes.value : null;
    const ensData = ensRes.status === 'fulfilled' ? ensRes.value : null;

    const bundle = normalizeMultiModelResponse(forecastRes.value, aqData, prevData, ensData, lat, lon);
    bundle.detailLevel = isExpert ? 'expert' : 'standard';
    setCached(activeKey, bundle);
    return { ...bundle, fromCache: false, cacheTimestamp: Date.now() };
  };

  if (cacheEntry?.data) {
    if (cacheEntry.stale && typeof onRevalidated === 'function') {
      fetchLiveBundle()
        .then((fresh) => onRevalidated(fresh))
        .catch(() => {});
    }
    const modeTag = cacheEntry.data.sourceMode === 'physics-fallback'
      ? 'physics-fallback'
      : cacheEntry.stale
      ? 'stale-cache'
      : 'cached-api';
    return {
      ...cacheEntry.data,
      detailLevel: cacheEntry.data.detailLevel || (isExpert ? 'expert' : 'standard'),
      gridResolutionLabel: cacheEntry.data.gridResolutionLabel || 'ECMWF ~9 km / ICON ~7 km',
      sourceMode: modeTag,
      cacheTimestamp: cacheEntry.ts,
      fromCache: true
    };
  }

  try {
    return await fetchLiveBundle();
  } catch (err) {
    console.warn('[WeatherService] Primary Open-Meteo failed, trying MET Norway backup:', err?.message);
    try {
      const metNoBundle = await fetchMetNoBackupBundle(lat, lon, elevationHint);
      metNoBundle.detailLevel = isExpert ? 'expert' : 'standard';
      const ts = Date.now();
      setCached(activeKey, metNoBundle);
      return { ...metNoBundle, fromCache: false, cacheTimestamp: ts };
    } catch (metErr) {
      console.warn('[WeatherService] MET Norway backup unavailable, checking IndexedDB offline cache:', metErr?.message);
    }

    const stalePrimary = await getCacheEntryAsync(activeKey, Infinity);
    const staleAlt = !stalePrimary?.data
      ? await getCacheEntryAsync(isExpert ? stdKey : expertKey, Infinity)
      : null;
    const staleEntry = stalePrimary?.data ? stalePrimary : staleAlt;
    if (staleEntry?.data) {
      return {
        ...staleEntry.data,
        detailLevel: staleEntry.data.detailLevel || (isExpert ? 'expert' : 'standard'),
        gridResolutionLabel: staleEntry.data.gridResolutionLabel || 'ECMWF ~9 km / ICON ~7 km',
        sourceMode: 'offline-cache',
        cacheTimestamp: staleEntry.ts,
        fromCache: true
      };
    }
    const fallback = generatePhysicsFallbackBundle(lat, lon, elevationHint);
    return {
      ...fallback,
      detailLevel: isExpert ? 'expert' : 'standard',
      gridResolutionLabel: 'ECMWF ~9 km / ICON ~7 km',
      fromCache: false
    };
  }
}

/**
 * Fetches nearest real ground station METAR observation via AviationWeather.gov,
 * strictly enforcing <= 65 km distance and <= 450 m elevation difference.
 */
export async function fetchNearestMetar(lat, lon, targetElevationM = null) {
  const key = cacheKey('metar_v2', lat, lon);
  const refElev = Number.isFinite(Number(targetElevationM))
    ? Number(targetElevationM)
    : estimateFallbackElevation(lat, lon);
  const cached = await getCacheEntryAsync(key, 15 * 60 * 1000);
  if (cached?.data && !cached.stale) {
    const dOk = Number(cached.data.distKm) <= 65;
    const eOk = cached.data.stationElevM === null || cached.data.stationElevM === undefined
      ? true
      : Math.abs(Number(cached.data.stationElevM) - refElev) <= 450;
    if (!cached.data.incompatible && dOk && eOk) {
      return { ...cached.data, fromCache: true, cacheTimestamp: cached.ts };
    }
    if (cached.data.isMetar && (!dOk || !eOk)) {
      return {
        stationId: cached.data.stationId,
        distKm: cached.data.distKm,
        stationElevM: cached.data.stationElevM,
        incompatible: true,
        incompatibleLabel: 'Yakın Rakım Uyumlu İstasyon Yok',
        isMetar: false,
        tempC: null,
        source: 'metar-topo-filtered'
      };
    }
  }

  const haversineKm = (aLat, aLon, bLat, bLon) => {
    const r = (d) => (d * Math.PI) / 180;
    const dLat = r(bLat - aLat);
    const dLon = r(bLon - aLon);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  try {
    const minLat = clamp(lat - 0.85, -85, 85).toFixed(3);
    const maxLat = clamp(lat + 0.85, -85, 85).toFixed(3);
    const minLon = clamp(lon - 0.95, -179, 179).toFixed(3);
    const maxLon = clamp(lon + 0.95, -179, 179).toFixed(3);
    const metarUrl = `${ENDPOINTS.metar}?bbox=${minLat},${minLon},${maxLat},${maxLon}&format=json`;

    let list = null;
    const bridge = typeof window !== 'undefined' ? window.AndroidNativeBridge : null;
    if (bridge && typeof bridge.fetchTextNative === 'function') {
      try {
        const txt = bridge.fetchTextNative(metarUrl);
        if (txt && txt.trim().startsWith('[')) list = JSON.parse(txt);
      } catch {
        list = null;
      }
    }
    if (!list) {
      list = await fetchJsonWithRetry(metarUrl, 6000, 0);
    }

    if (Array.isArray(list) && list.length > 0) {
      let best = null;
      let bestDist = Infinity;
      let closestRejected = null;
      let closestRejectedDist = Infinity;

      for (const m of list) {
        const mLat = Number(m.lat);
        const mLon = Number(m.lon);
        if (!Number.isFinite(mLat) || !Number.isFinite(mLon) || !Number.isFinite(Number(m.temp))) continue;
        const dKm = haversineKm(lat, lon, mLat, mLon);
        const mElev = Number.isFinite(Number(m.elev)) ? Math.round(Number(m.elev)) : null;
        const elevOk = mElev === null || Math.abs(mElev - refElev) <= 450;

        if (dKm <= 65 && elevOk) {
          if (dKm < bestDist) {
            bestDist = dKm;
            best = m;
          }
        } else if (dKm < closestRejectedDist) {
          closestRejectedDist = dKm;
          closestRejected = m;
        }
      }

      if (best) {
        const out = {
          stationId: String(best.icaoId || best.stationId || 'METAR'),
          stationName: String(best.name || best.icaoId || 'Havalimanı İstasyonu'),
          distKm: Number(bestDist.toFixed(1)),
          stationElevM: Number.isFinite(Number(best.elev)) ? Math.round(Number(best.elev)) : null,
          tempC: Number(Number(best.temp).toFixed(1)),
          dewC: Number.isFinite(Number(best.dewp)) ? Number(Number(best.dewp).toFixed(1)) : null,
          altimHpa: Number.isFinite(Number(best.altim)) ? Number(Number(best.altim).toFixed(1)) : null,
          windKmh: Number.isFinite(Number(best.wspd)) ? Math.round(Number(best.wspd) * 1.852) : null,
          windDirDeg: Number.isFinite(Number(best.wdir)) ? Math.round(Number(best.wdir)) : null,
          rawOb: String(best.rawOb || ''),
          obsTime: String(best.reportTime || best.obsTime || new Date().toISOString()),
          isMetar: true,
          incompatible: false,
          source: 'aviationweather-metar',
          cacheTimestamp: Date.now()
        };
        setCached(key, out);
        return out;
      }

      if (closestRejected) {
        const rejectedOut = {
          stationId: String(closestRejected.icaoId || closestRejected.stationId || 'METAR'),
          distKm: Number(closestRejectedDist.toFixed(1)),
          stationElevM: Number.isFinite(Number(closestRejected.elev)) ? Math.round(Number(closestRejected.elev)) : null,
          incompatible: true,
          incompatibleLabel: 'Yakın Rakım Uyumlu İstasyon Yok',
          isMetar: false,
          tempC: null,
          source: 'metar-topo-filtered',
          cacheTimestamp: Date.now()
        };
        setCached(key, rejectedOut);
        return rejectedOut;
      }
    }
  } catch {
    // AviationWeather unavailable or CORS-blocked on localhost; fallback below
  }

  if (cached?.data && !cached.data.incompatible) {
    return { ...cached.data, source: 'stale-metar-cache', cacheTimestamp: cached.ts };
  }

  try {
    const params = new URLSearchParams({
      latitude: Number(lat).toFixed(4),
      longitude: Number(lon).toFixed(4),
      current: 'temperature_2m,relative_humidity_2m,dew_point_2m,pressure_msl,wind_speed_10m,wind_direction_10m',
      forecast_days: '1',
      timezone: 'auto'
    });
    const curJson = await fetchJsonWithRetry(`${ENDPOINTS.forecast}?${params.toString()}`, 6000, 0);
    const cur = curJson?.current;
    if (cur && Number.isFinite(Number(cur.temperature_2m))) {
      const out = {
        stationId: 'OM-GRID',
        stationName: 'Open-Meteo Yüzey Analizi',
        distKm: 0,
        tempC: Number(Number(cur.temperature_2m).toFixed(1)),
        dewC: Number.isFinite(Number(cur.dew_point_2m)) ? Number(Number(cur.dew_point_2m).toFixed(1)) : null,
        altimHpa: Number.isFinite(Number(cur.pressure_msl)) ? Number(Number(cur.pressure_msl).toFixed(1)) : null,
        windKmh: Number.isFinite(Number(cur.wind_speed_10m)) ? Math.round(Number(cur.wind_speed_10m)) : null,
        windDirDeg: Number.isFinite(Number(cur.wind_direction_10m)) ? Math.round(Number(cur.wind_direction_10m)) : null,
        rawOb: null,
        obsTime: String(cur.time || new Date().toISOString()),
        isMetar: false,
        incompatible: false,
        source: 'open-meteo-surface',
        cacheTimestamp: Date.now()
      };
      setCached(key, out);
      return out;
    }
  } catch {
    // Offline
  }
  return null;
}

/**
 * Geocoding search with instant fallback to local Turkish/Global city catalog.
 */
export async function searchLocations(query) {
  const q = String(query || '').trim();
  if (!q) return PRESET_LOCATIONS.slice(0, 8);

  const lower = q.toLocaleLowerCase('tr-TR');
  const localMatches = PRESET_LOCATIONS.filter(
    (p) =>
      p.name.toLocaleLowerCase('tr-TR').includes(lower) ||
      p.admin1.toLocaleLowerCase('tr-TR').includes(lower) ||
      p.country.toLocaleLowerCase('tr-TR').includes(lower)
  );

  try {
    const url = `${ENDPOINTS.geocoding}?name=${encodeURIComponent(q)}&count=7&language=tr&format=json`;
    const data = await fetchJsonWithRetry(url, 5500, 0);
    const results = (data.results || []).map((r) => ({
      name: r.name,
      admin1: r.admin1 || r.country || '',
      country: r.country || '',
      latitude: r.latitude,
      longitude: r.longitude,
      elevation: safeNum(r.elevation, estimateFallbackElevation(r.latitude, r.longitude))
    }));
    if (results.length > 0) return results;
  } catch {
    // Offline geocoding fallback
  }

  return localMatches.length > 0 ? localMatches : PRESET_LOCATIONS.slice(0, 5);
}

/**
 * Elevation profile fetcher for route waypoints.
 */
export async function fetchElevations(points) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const lats = points.map((p) => Number(p.lat).toFixed(4)).join(',');
  const lons = points.map((p) => Number(p.lon).toFixed(4)).join(',');
  try {
    const url = `${ENDPOINTS.elevation}?latitude=${lats}&longitude=${lons}`;
    const data = await fetchJsonWithRetry(url, 6500, 1);
    if (Array.isArray(data.elevation) && data.elevation.length === points.length) {
      return data.elevation.map((e, i) => safeNum(e, estimateFallbackElevation(points[i].lat, points[i].lon)));
    }
  } catch {
    // Fallback below
  }
  return points.map((p) => estimateFallbackElevation(p.lat, p.lon));
}

/**
 * Archive API fetcher for 10-year historical climate twin analysis.
 */
export async function fetchArchiveDaily(lat, lon, startDate, endDate) {
  const key = cacheKey('archive', lat, lon, `${startDate}_${endDate}`);
  const cached = await getCachedAsync(key);
  if (cached) return cached;

  const params = new URLSearchParams({
    latitude: String(Number(lat).toFixed(3)),
    longitude: String(Number(lon).toFixed(3)),
    start_date: startDate,
    end_date: endDate,
    daily: 'temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,wind_speed_10m_max,pressure_msl_mean',
    timezone: 'auto'
  });

  try {
    const data = await fetchJsonWithRetry(`${ENDPOINTS.archive}?${params.toString()}`, 8000, 1);
    if (data?.daily?.time?.length) {
      setCached(key, data);
      return data;
    }
  } catch {
    // Will be handled by historicalAnalog deterministic fallback
  }
  return null;
}

/**
 * RainViewer live weather radar & infrared satellite frame index fetcher.
 */
export async function fetchRainViewerMetadata() {
  const memKey = 'rainviewer_meta_v1';
  const mem = memoryCache.get(memKey);
  if (mem && Date.now() - mem.ts < 5 * 60 * 1000) return mem.data;

  try {
    const json = await fetchJsonWithRetry(ENDPOINTS.rainviewer, 8000, 0);
    const host = json?.host || 'https://tilecache.rainviewer.com';
    const past = Array.isArray(json?.radar?.past) ? json.radar.past : [];
    const nowcast = Array.isArray(json?.radar?.nowcast) ? json.radar.nowcast : [];
    const satIr = Array.isArray(json?.satellite?.infrared) ? json.satellite.infrared : [];
    const radarFrames = [...past, ...nowcast].map((f) => ({
      time: Number(f.time),
      path: String(f.path || ''),
      isNowcast: nowcast.includes(f)
    })).filter((f) => f.path);

    const out = {
      host,
      generated: safeNum(json?.generated, Math.floor(Date.now() / 1000)),
      radarFrames,
      satelliteFrames: satIr.map((f) => ({ time: Number(f.time), path: String(f.path || '') })).filter((f) => f.path),
      sourceMode: radarFrames.length ? 'live-rainviewer' : 'empty'
    };
    memoryCache.set(memKey, { ts: Date.now(), data: out });
    return out;
  } catch {
    return { host: null, generated: 0, radarFrames: [], satelliteFrames: [], sourceMode: 'offline' };
  }
}

function findUtcHourZeroIndex(times) {
  if (!Array.isArray(times) || !times.length) return 0;
  const nowUtcIso = new Date().toISOString().slice(0, 13) + ':00';
  let idx = times.indexOf(nowUtcIso);
  if (idx >= 0) return idx;
  const nowMs = Date.now();
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < times.length; i++) {
    const ms = Date.parse(times[i] + 'Z');
    const diff = Math.abs(ms - nowMs);
    if (Number.isFinite(diff) && diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

/**
 * Generates deterministic synthetic synoptic grid when Open-Meteo is offline.
 */
function buildFallbackSynopticGrid(minLat, maxLat, minLon, maxLon, rows, cols, centerRef) {
  const times = [];
  const startMs = Date.now() - 24 * 3600000;
  for (let h = 0; h < 72; h++) {
    const d = new Date(startMs + h * 3600000);
    times.push(d.toISOString().slice(0, 13) + ':00');
  }
  const nowIdx = 24;
  const cells = [];
  for (let r = 0; r < rows; r++) {
    const lat = minLat + (rows > 1 ? (r / (rows - 1)) * (maxLat - minLat) : 0);
    for (let c = 0; c < cols; c++) {
      const lon = minLon + (cols > 1 ? (c / (cols - 1)) * (maxLon - minLon) : 0);
      const ptsHours = {};
      const vars = [
        'temperature_2m', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
        'wind_speed_850hPa', 'wind_direction_850hPa', 'wind_speed_500hPa', 'wind_direction_500hPa',
        'precipitation', 'snow_depth', 'cape', 'freezing_level_height'
      ];
      vars.forEach((v) => { ptsHours[v] = new Array(72); });
      const elev = estimateFallbackElevation(lat, lon);
      for (let h = 0; h < 72; h++) {
        const off = h - nowIdx;
        const shift = off * 0.12;
        const wave = Math.sin(lon * 0.19 - shift) * Math.cos(lat * 0.22 + shift * 0.5);
        const trough = Math.sin((lon - 31) * 0.24 + (lat - 40) * 0.21 - shift);
        const baseT = safeNum(centerRef?.tempC, 9) - (lat - 40) * 0.65 - (elev / 1000) * 6.2 + trough * 2.4;
        const msl = clamp(safeNum(centerRef?.pressureHpa, 1014) - trough * 7.5 + wave * 3.5, 975, 1042);
        const w10 = clamp(safeNum(centerRef?.windKmh, 16) * (0.75 + 0.55 * Math.abs(wave)), 3, 75);
        const wd10 = (safeNum(centerRef?.windDirDeg, 225) + trough * 32 + 360) % 360;
        const w850 = clamp(w10 * 1.9 + 12 * Math.abs(trough), 8, 145);
        const w500 = clamp(w850 * 1.65, 15, 220);
        const prec = trough > 0.35 ? clamp((trough - 0.35) * 4.2 + safeNum(centerRef?.precipMm, 0) * 0.8, 0, 12) : 0;

        ptsHours.temperature_2m[h] = Number(baseT.toFixed(1));
        ptsHours.pressure_msl[h] = Number(msl.toFixed(1));
        ptsHours.wind_speed_10m[h] = Number(w10.toFixed(1));
        ptsHours.wind_direction_10m[h] = Math.round(wd10);
        ptsHours.wind_gusts_10m[h] = Number((w10 * 1.48).toFixed(1));
        ptsHours.wind_speed_850hPa[h] = Number(w850.toFixed(1));
        ptsHours.wind_direction_850hPa[h] = Math.round((wd10 + 22) % 360);
        ptsHours.wind_speed_500hPa[h] = Number(w500.toFixed(1));
        ptsHours.wind_direction_500hPa[h] = Math.round((wd10 + 44) % 360);
        ptsHours.precipitation[h] = Number(prec.toFixed(2));
        ptsHours.snow_depth[h] = baseT <= 1.0 && elev > 600 ? Number(clamp((1.5 - baseT) * 0.04, 0, 0.9).toFixed(2)) : 0;
        ptsHours.cape[h] = baseT > 14 && trough > 0.3 ? Math.round(trough * 480) : 15;
        ptsHours.freezing_level_height[h] = Math.round(clamp(elev + Math.max(0, baseT) * 155, 0, 4800));
      }
      cells.push({ lat, lon, elevation: elev, hourly: ptsHours });
    }
  }
  return {
    rows,
    cols,
    minLat,
    maxLat,
    minLon,
    maxLon,
    times,
    nowIdx,
    cells,
    sourceMode: 'physics-fallback'
  };
}

/**
 * Fetches spatial Open-Meteo multi-point grid covering viewport bounds for
 * bilinear wind particles (10m/850/500 hPa), Marching Squares MSL isobars, Temp & Snow overlays.
 */
export async function fetchSynopticGrid(bounds, { rows = 6, cols = 7, centerRef = null } = {}) {
  const snapDown = (v) => Math.floor(v * 2) / 2;
  const snapUp = (v) => Math.ceil(v * 2) / 2;
  const minLat = clamp(snapDown(safeNum(bounds?.south, 34)), -78, 76);
  const maxLat = clamp(snapUp(safeNum(bounds?.north, 44)), minLat + 1.5, 80);
  const minLon = clamp(snapDown(safeNum(bounds?.west, 24)), -178, 176);
  const maxLon = clamp(snapUp(safeNum(bounds?.east, 44)), minLon + 2.0, 179);

  const gKey = `grid_v3_${minLat.toFixed(1)}_${maxLat.toFixed(1)}_${minLon.toFixed(1)}_${maxLon.toFixed(1)}_${rows}x${cols}`;
  const gridCache = await getCacheEntryAsync(gKey, 15 * 60 * 1000);
  if (gridCache && !gridCache.stale) {
    return { ...gridCache.data, cacheTimestamp: gridCache.ts };
  }

  const lats = [];
  const lons = [];
  for (let r = 0; r < rows; r++) {
    const lat = minLat + (rows > 1 ? (r / (rows - 1)) * (maxLat - minLat) : 0);
    for (let c = 0; c < cols; c++) {
      const lon = minLon + (cols > 1 ? (c / (cols - 1)) * (maxLon - minLon) : 0);
      lats.push(lat.toFixed(3));
      lons.push(lon.toFixed(3));
    }
  }

  const vars = [
    'temperature_2m',
    'pressure_msl',
    'wind_speed_10m',
    'wind_direction_10m',
    'wind_gusts_10m',
    'wind_speed_850hPa',
    'wind_direction_850hPa',
    'wind_speed_500hPa',
    'wind_direction_500hPa',
    'precipitation',
    'snow_depth',
    'cape',
    'freezing_level_height'
  ];

  const params = new URLSearchParams({
    latitude: lats.join(','),
    longitude: lons.join(','),
    hourly: vars.join(','),
    past_days: '1',
    forecast_days: '2',
    timezone: 'GMT'
  });

  try {
    const raw = await fetchJsonWithRetry(`${ENDPOINTS.forecast}?${params.toString()}`, 8000, 0);
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length !== lats.length || !list[0]?.hourly?.time?.length) {
      throw new Error('Unexpected synoptic grid shape');
    }
    const times = list[0].hourly.time;
    const nowIdx = findUtcHourZeroIndex(times);
    const cells = list.map((item, idx) => {
      const lat = Number(lats[idx]);
      const lon = Number(lons[idx]);
      const elev = safeNum(item.elevation, estimateFallbackElevation(lat, lon));
      const hObj = {};
      vars.forEach((v) => {
        const arr = item.hourly?.[v] || [];
        hObj[v] = times.map((_, ti) => safeNum(arr[ti], 0));
      });
      return { lat, lon, elevation: Math.round(elev), hourly: hObj };
    });

    const out = {
      rows,
      cols,
      minLat,
      maxLat,
      minLon,
      maxLon,
      times,
      nowIdx,
      cells,
      sourceMode: 'live-grid',
      cacheTimestamp: Date.now()
    };
    setCached(gKey, out);
    return out;
  } catch (err) {
    if (gridCache?.data) {
      return {
        ...gridCache.data,
        sourceMode: err?.status === 429 ? 'rate-limited-cache' : 'stale-cache',
        cacheTimestamp: gridCache.ts
      };
    }
    const fb = buildFallbackSynopticGrid(minLat, maxLat, minLon, maxLon, rows, cols, centerRef);
    return fb;
  }
}

/**
 * Fetches point weather telemetry when clicking anywhere on the radar map.
 */
export async function fetchPointSpotWeather(lat, lon, hourOffset = 0) {
  const cLat = clamp(lat, -82, 82);
  const cLon = clamp(lon, -179, 179);
  const vars = [
    'temperature_2m',
    'relative_humidity_2m',
    'precipitation',
    'wind_speed_10m',
    'wind_direction_10m',
    'wind_gusts_10m',
    'wind_speed_850hPa',
    'wind_direction_850hPa',
    'wind_speed_500hPa',
    'wind_direction_500hPa',
    'pressure_msl',
    'cape',
    'freezing_level_height',
    'snow_depth'
  ];
  const params = new URLSearchParams({
    latitude: cLat.toFixed(4),
    longitude: cLon.toFixed(4),
    hourly: vars.join(','),
    past_days: '1',
    forecast_days: '2',
    timezone: 'GMT'
  });

  try {
    const data = await fetchJsonWithRetry(`${ENDPOINTS.forecast}?${params.toString()}`, 6500, 0);
    const h = data?.hourly;
    if (!h?.time?.length) throw new Error('Empty spot response');
    const baseIdx = findUtcHourZeroIndex(h.time);
    const idx = clamp(baseIdx + Math.round(hourOffset), 0, h.time.length - 1);
    const snowCm = Number((safeNum(h.snow_depth?.[idx], 0) * 100).toFixed(1));
    return {
      lat: cLat,
      lon: cLon,
      elevationM: Math.round(safeNum(data.elevation, estimateFallbackElevation(cLat, cLon))),
      tempC: Number(safeNum(h.temperature_2m?.[idx], 0).toFixed(1)),
      rh: Math.round(safeNum(h.relative_humidity_2m?.[idx], 65)),
      precipMm: Number(safeNum(h.precipitation?.[idx], 0).toFixed(2)),
      windKmh: Number(safeNum(h.wind_speed_10m?.[idx], 0).toFixed(1)),
      windDirDeg: Math.round(safeNum(h.wind_direction_10m?.[idx], 0)),
      windGustKmh: Number(safeNum(h.wind_gusts_10m?.[idx], 0).toFixed(1)),
      wind850Kmh: Number(safeNum(h.wind_speed_850hPa?.[idx], 0).toFixed(1)),
      wind850DirDeg: Math.round(safeNum(h.wind_direction_850hPa?.[idx], 0)),
      wind500Kmh: Number(safeNum(h.wind_speed_500hPa?.[idx], 0).toFixed(1)),
      wind500DirDeg: Math.round(safeNum(h.wind_direction_500hPa?.[idx], 0)),
      pressureHpa: Number(safeNum(h.pressure_msl?.[idx], 1013).toFixed(1)),
      cape: Math.round(safeNum(h.cape?.[idx], 0)),
      freezingLevelM: Math.round(safeNum(h.freezing_level_height?.[idx], 1500)),
      snowDepthCm: snowCm,
      timeUtc: h.time[idx],
      sourceMode: 'live-spot'
    };
  } catch {
    return null;
  }
}

/**
 * Fetches true driving routes & alternatives between two coordinates via OSRM public API,
 * with clean multi-segment corridor fallback if OSRM is unreachable.
 */
export async function fetchOSRMRoute(lat1, lon1, lat2, lon2) {
  const key = `osrm_v2_${Number(lat1).toFixed(3)}_${Number(lon1).toFixed(3)}_${Number(lat2).toFixed(3)}_${Number(lon2).toFixed(3)}`;
  const cachedEntry = await getCacheEntryAsync(key, CACHE_TTL_MS);
  if (cachedEntry && !cachedEntry.stale) {
    return cachedEntry.data;
  }

  const coordsPath = `${Number(lon1).toFixed(5)},${Number(lat1).toFixed(5)};${Number(lon2).toFixed(5)},${Number(lat2).toFixed(5)}?overview=full&geometries=geojson&alternatives=true`;
  const candidates = [
    { url: `${ENDPOINTS.osrm}/${coordsPath}`, mode: 'live-osrm' },
    { url: `${ENDPOINTS.osrmBackup}/${coordsPath}`, mode: 'backup-osrm-de' }
  ];

  let hitRateLimit = false;
  for (const cand of candidates) {
    try {
      const json = await fetchJsonWithRetry(cand.url, 6000, 0);
      if (json?.code === 'Ok' && Array.isArray(json.routes) && json.routes.length > 0) {
        const nowTs = Date.now();
        const routes = json.routes.map((rt, idx) => {
          const rawCoords = Array.isArray(rt?.geometry?.coordinates) ? rt.geometry.coordinates : [];
          const pts = rawCoords.map(([lon, lat]) => ({ lat: Number(lat), lon: Number(lon) }));
          const legSummary = rt.legs?.map((l) => l.summary).filter(Boolean).join(' • ') || (idx === 0 ? 'Ana Karayolu' : `Alternatif ${idx}`);
          return {
            index: idx,
            distanceKm: Number((safeNum(rt.distance, 0) / 1000).toFixed(1)),
            durationSec: Math.max(300, Math.round(safeNum(rt.duration, 3600))),
            summaryName: legSummary,
            geometryPoints: pts,
            sourceMode: cand.mode,
            cacheTimestamp: nowTs
          };
        });
        setCached(key, routes);
        return routes;
      }
    } catch (err) {
      if (err?.status === 429) hitRateLimit = true;
    }
  }

  if (cachedEntry?.data?.length) {
    return cachedEntry.data.map((rt) => ({
      ...rt,
      sourceMode: hitRateLimit ? 'rate-limited-cache' : 'stale-cache',
      cacheTimestamp: cachedEntry.ts
    }));
  }

  // Fallback interpolated corridor when all OSRM mirrors fail
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const directKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const roadKm = Number((directKm * 1.24).toFixed(1));
  const pts = [];
  for (let i = 0; i <= 24; i++) {
    const f = i / 24;
    pts.push({
      lat: Number((lat1 + (lat2 - lat1) * f).toFixed(5)),
      lon: Number((lon1 + (lon2 - lon1) * f).toFixed(5))
    });
  }
  return [{
    index: 0,
    distanceKm: roadKm,
    durationSec: Math.round((roadKm / 85) * 3600),
    summaryName: 'Kuş Uçuşu / Koridor Yedeği',
    geometryPoints: pts,
    sourceMode: 'fallback-corridor'
  }];
}

/**
 * Batch fetches 72h hourly weather arrays across all corridor waypoints in one single request.
 */
export async function fetchRouteCorridorWeather(waypoints) {
  if (!Array.isArray(waypoints) || !waypoints.length) return [];
  const vars = [
    'temperature_2m',
    'relative_humidity_2m',
    'precipitation',
    'cloud_cover',
    'cloud_cover_low',
    'cloud_cover_mid',
    'cloud_cover_high',
    'visibility',
    'wind_speed_10m',
    'wind_direction_10m',
    'wind_gusts_10m',
    'temperature_1000hPa',
    'temperature_925hPa',
    'temperature_850hPa',
    'temperature_700hPa',
    'relative_humidity_925hPa',
    'relative_humidity_850hPa',
    'relative_humidity_700hPa',
    'wind_speed_850hPa',
    'wind_speed_500hPa',
    'geopotential_height_1000hPa',
    'geopotential_height_925hPa',
    'geopotential_height_850hPa',
    'geopotential_height_700hPa',
    'geopotential_height_500hPa',
    'freezing_level_height',
    'shortwave_radiation'
  ];

  const lats = waypoints.map((p) => Number(p.lat).toFixed(4)).join(',');
  const lons = waypoints.map((p) => Number(p.lon).toFixed(4)).join(',');

  const params = new URLSearchParams({
    latitude: lats,
    longitude: lons,
    hourly: vars.join(','),
    forecast_days: '3',
    timezone: 'auto'
  });

  try {
    const raw = await fetchJsonWithRetry(`${ENDPOINTS.forecast}?${params.toString()}`, 6000, 1);
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length !== waypoints.length) throw new Error('Corridor batch mismatch');
    return list.map((item, idx) => ({
      gridElevation: safeNum(item.elevation, estimateFallbackElevation(waypoints[idx].lat, waypoints[idx].lon)),
      times: item.hourly?.time || [],
      hourly: item.hourly || {},
      sourceMode: 'live-api'
    }));
  } catch {
    return waypoints.map((wp) => {
      const fb = generatePhysicsFallbackBundle(wp.lat, wp.lon, wp.elevationM);
      return {
        gridElevation: fb.elevation,
        times: fb.times,
        hourly: fb.models.ecmwf,
        sourceMode: 'physics-fallback'
      };
    });
  }
}

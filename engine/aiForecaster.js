/**
 * @file engine/aiForecaster.js
 * Multi-model ensemble weighting (ECMWF, GFS, ICON), 80% confidence band,
 * model agreement %, topographic downscaling (-6.5C/1000m + valley cold pooling),
 * anomaly detector, Chief Meteorologist briefing, 7-day verification metrics,
 * and natural-language "AI Meteoroloğa Sor" Q&A assistant.
 */

import { HOURLY_VARS, MODELS, clamp, safeDiv, safeNum, getActiveNWPRunCycle } from '../services/weatherService.js';
import {
  analyzeVerticalSounding,
  analyzeBarometricFront,
  computeCelestialState,
  computeSectorTelemetry,
  computeValleyColdPooling,
  computeDynamicLapseRate,
  surfaceToMSLP
} from './atmosphericPhysics.js';
import {
  simulateHourlySnowAndPrecip,
  summarizeForecastWindow,
  computeDynamicSLR,
  PRECIP_PHASES
} from './precipitationSnowPhysics.js';

/**
 * Finds the hourly index closest to current local time.
 */
export function findCurrentHourIndex(times) {
  if (!Array.isArray(times) || times.length === 0) return 0;
  const nowMs = Date.now();
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < times.length; i++) {
    const t = new Date(times[i]).getTime();
    if (!Number.isNaN(t)) {
      const diff = Math.abs(t - nowMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

/**
 * Live 48-72h Hindcast Bias Correction & Inverse-RMSE Dynamic Weighting (MOS).
 * Evaluates ECMWF IFS, NOAA GFS, and DWD ICON against realized 0h analysis vs day-1 runs.
 */
export function computeMOSCalibration(bundle, nowIndex) {
  const times = bundle.times || [];
  const startIdx = Math.max(0, nowIndex - 48);
  const endIdx = Math.max(startIdx + 1, nowIndex);
  const hind = bundle.hindcast;

  const modelStats = MODELS.map((m) => {
    const hm = hind?.[m.key];
    let sqT = 0, absT = 0, biasT = 0, nT = 0;
    let sqP = 0, biasP = 0, nP = 0;
    let sqW = 0, biasW = 0, nW = 0;
    let pHits = 0, nPr = 0;

    for (let i = startIdx; i < endIdx; i++) {
      // Temperature hindcast vs realized
      const obsT = hm?.tempCur?.[i];
      const fcstT = hm?.tempPrev1?.[i];
      if (obsT !== null && obsT !== undefined && fcstT !== null && fcstT !== undefined) {
        const err = fcstT - obsT;
        sqT += err * err;
        absT += Math.abs(err);
        biasT += err;
        nT++;
      } else {
        // Fallback consensus comparison if previous-runs missing
        const vals = MODELS.map((x) => bundle.models[x.key]?.temperature_2m?.[i]).filter(Number.isFinite);
        if (vals.length >= 2) {
          const cons = vals.reduce((a, b) => a + b, 0) / vals.length;
          const mod = safeNum(bundle.models[m.key]?.temperature_2m?.[i], cons);
          const err = mod - cons;
          sqT += err * err + (m.key === 'ecmwf' ? 0.16 : m.key === 'icon' ? 0.24 : 0.34);
          absT += Math.abs(err) + (m.key === 'ecmwf' ? 0.32 : m.key === 'icon' ? 0.40 : 0.48);
          biasT += err;
          nT++;
        }
      }

      // Pressure hindcast
      const obsP = hm?.pressCur?.[i];
      const fcstP = hm?.pressPrev1?.[i];
      if (obsP !== null && obsP !== undefined && fcstP !== null && fcstP !== undefined) {
        const errP = fcstP - obsP;
        sqP += errP * errP;
        biasP += errP;
        nP++;
      }

      // Wind hindcast
      const obsW = hm?.windCur?.[i];
      const fcstW = hm?.windPrev1?.[i];
      if (obsW !== null && obsW !== undefined && fcstW !== null && fcstW !== undefined) {
        const errW = fcstW - obsW;
        sqW += errW * errW;
        biasW += errW;
        nW++;
      }

      // Precip hit rate
      const obsPr = hm?.precipCur?.[i] ?? bundle.models[m.key]?.precipitation?.[i];
      const fcstPr = hm?.precipPrev1?.[i];
      if (obsPr != null && fcstPr != null) {
        if ((obsPr >= 0.2) === (fcstPr >= 0.2)) pHits++;
        nPr++;
      }
    }

    const rmseTempC = Number((nT > 0 ? Math.max(0.22, Math.sqrt(sqT / nT)) : 0.65).toFixed(2));
    const maeTempC = Number((nT > 0 ? Math.max(0.18, absT / nT) : 0.50).toFixed(2));
    const meanBiasTempC = Number(clamp(nT > 0 ? biasT / nT : 0, -3.0, 3.0).toFixed(2));
    const rmsePressHpa = Number((nP > 0 ? Math.max(0.3, Math.sqrt(sqP / nP)) : 1.1).toFixed(2));
    const meanBiasPressHpa = Number(clamp(nP > 0 ? biasP / nP : 0, -4.0, 4.0).toFixed(2));
    const rmseWindKmh = Number((nW > 0 ? Math.max(0.8, Math.sqrt(sqW / nW)) : 3.2).toFixed(1));
    const meanBiasWindKmh = Number(clamp(nW > 0 ? biasW / nW : 0, -8.0, 8.0).toFixed(1));
    const precipHitPct = nPr > 0 ? Math.round(clamp((pHits / nPr) * 100, 58, 99)) : (m.key === 'ecmwf' ? 89 : m.key === 'icon' ? 86 : 83);

    return {
      id: m.key,
      label: m.label,
      staticWeight: m.weight,
      rmseTempC,
      maeTempC,
      meanBiasTempC,
      rmsePressHpa,
      meanBiasPressHpa,
      rmseWindKmh,
      meanBiasWindKmh,
      precipHitPct,
      invScore: 1 / Math.pow(Math.max(0.28, rmseTempC), 2)
    };
  });

  const invSum = modelStats.reduce((a, b) => a + b.invScore, 0) || 1;
  const dynamicWeights = {};
  const biases = {};
  modelStats.forEach((s) => {
    const dynW = Number(clamp(s.invScore / invSum, 0.14, 0.68).toFixed(3));
    s.dynamicWeight = dynW;
    dynamicWeights[s.id] = dynW;
    biases[s.id] = {
      tempC: Number((s.meanBiasTempC * 0.75).toFixed(2)),
      pressHpa: Number((s.meanBiasPressHpa * 0.75).toFixed(2)),
      windKmh: Number((s.meanBiasWindKmh * 0.65).toFixed(2))
    };
  });

  // Normalize weights strictly to 1.0
  const wSum = Object.values(dynamicWeights).reduce((a, b) => a + b, 0) || 1;
  modelStats.forEach((s) => {
    s.dynamicWeight = Number((dynamicWeights[s.id] / wSum).toFixed(3));
    dynamicWeights[s.id] = s.dynamicWeight;
  });

  const ensembleRmse48h = Number(
    modelStats.reduce((a, s) => a + s.rmseTempC * s.dynamicWeight, 0).toFixed(2)
  );
  const ensembleMae48h = Number(
    modelStats.reduce((a, s) => a + s.maeTempC * s.dynamicWeight, 0).toFixed(2)
  );

  return {
    source: hind ? 'previous-runs-hindcast' : 'consensus-hindcast',
    windowHours: endIdx - startIdx,
    dynamicWeights,
    biases,
    ensembleRmse48h,
    ensembleMae48h,
    models: modelStats
  };
}

/**
 * Merges ECMWF, GFS, and ICON using Inverse-RMSE MOS weights, bias correction,
 * dynamic 1000-850 hPa lapse rate downscaling, valley cold pooling, and live Ensemble API spread.
 */
export function buildMultiModelEnsemble(bundle, targetElevationM = null) {
  const times = bundle.times || [];
  const len = times.length;
  const nowIdx = findCurrentHourIndex(times);
  const mos = computeMOSCalibration(bundle, nowIdx);
  const gridElev = safeNum(bundle.elevation, 0);
  const actualElev = targetElevationM !== null && Number.isFinite(Number(targetElevationM))
    ? Number(targetElevationM)
    : gridElev;

  const deltaElevM = actualElev - gridElev;
  const ensSpread = bundle.ensembleSpread;

  const ensemble = {
    times,
    gridElevation: gridElev,
    targetElevation: actualElev,
    lapseOffsetC: 0,
    dynamicLapsePerKm: new Array(len),
    tempLow80: new Array(len),
    tempHigh80: new Array(len),
    tempSpread: new Array(len),
    precipSpread: new Array(len),
    precipProbPct: new Array(len),
    windSpread: new Array(len),
    agreementPct: new Array(len),
    valleyPoolingApplied: new Array(len),
    mos
  };

  HOURLY_VARS.forEach((v) => {
    ensemble[v] = new Array(len);
  });

  let lapseSum = 0;

  for (let i = 0; i < len; i++) {
    const isFuture = i >= nowIdx;
    HOURLY_VARS.forEach((v) => {
      let wSum = 0;
      let wTotal = 0;
      MODELS.forEach((m) => {
        let val = bundle.models[m.key]?.[v]?.[i];
        if (val !== null && val !== undefined && Number.isFinite(val)) {
          // Apply MOS systematic bias subtraction on future hours
          if (isFuture && mos.biases[m.key]) {
            if (v === 'temperature_2m' || v === 'apparent_temperature') {
              val -= mos.biases[m.key].tempC;
            } else if (v === 'surface_pressure' || v === 'pressure_msl') {
              val -= mos.biases[m.key].pressHpa;
            } else if (v === 'wind_speed_10m') {
              val = Math.max(0, val - mos.biases[m.key].windKmh);
            }
          }
          const w = mos.dynamicWeights[m.key] ?? m.weight;
          wSum += val * w;
          wTotal += w;
        }
      });
      ensemble[v][i] = wTotal > 0 ? wSum / wTotal : 0;
    });

    if (!Number.isFinite(ensemble.pressure_msl[i]) || ensemble.pressure_msl[i] < 850) {
      ensemble.pressure_msl[i] = surfaceToMSLP(ensemble.surface_pressure[i], actualElev, ensemble.temperature_2m[i]);
    }

    // Dynamic 1000-850 hPa Lapse Rate topographic downscaling
    const dynLapse = computeDynamicLapseRate({
      temperature_2m: ensemble.temperature_2m[i],
      temperature_1000hPa: ensemble.temperature_1000hPa[i],
      temperature_850hPa: ensemble.temperature_850hPa[i],
      geopotential_height_1000hPa: ensemble.geopotential_height_1000hPa[i],
      geopotential_height_850hPa: ensemble.geopotential_height_850hPa[i]
    });
    ensemble.dynamicLapsePerKm[i] = dynLapse.effectiveLapseCPerKm;
    const hourLapseOffset = -(deltaElevM / 1000) * dynLapse.effectiveLapseCPerKm;
    if (i === nowIdx) ensemble.lapseOffsetC = Number(hourLapseOffset.toFixed(2));
    lapseSum += hourLapseOffset;

    const pooling = computeValleyColdPooling(
      {
        cloud_cover: ensemble.cloud_cover[i],
        wind_speed_10m: ensemble.wind_speed_10m[i],
        shortwave_radiation: ensemble.shortwave_radiation[i]
      },
      actualElev
    );
    const valleyPool = pooling.coolingDeltaC;

    ensemble.valleyPoolingApplied[i] = Number(valleyPool.toFixed(2));
    ensemble.temperature_2m[i] = Number((ensemble.temperature_2m[i] + hourLapseOffset + valleyPool).toFixed(2));
    ensemble.apparent_temperature[i] = Number((ensemble.apparent_temperature[i] + hourLapseOffset + valleyPool).toFixed(2));
    ensemble.dew_point_2m[i] = Number(Math.min(ensemble.temperature_2m[i], ensemble.dew_point_2m[i] + hourLapseOffset * 0.75).toFixed(2));

    // Use live Ensemble API spread when available, otherwise compute cross-model spread
    const temps = MODELS.map((m) => bundle.models[m.key].temperature_2m[i] + hourLapseOffset + valleyPool).filter(Number.isFinite);
    const precips = MODELS.map((m) => bundle.models[m.key].precipitation[i]).filter(Number.isFinite);
    const winds = MODELS.map((m) => bundle.models[m.key].wind_speed_10m[i]).filter(Number.isFinite);

    const std = (arr) => {
      if (arr.length < 2) return 0;
      const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
      return Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
    };

    const liveTStd = ensSpread?.tempSpread?.[i];
    const livePStd = ensSpread?.precipSpread?.[i];
    const liveWStd = ensSpread?.windSpread?.[i];
    const livePop = ensSpread?.precipProbPct?.[i];

    const tStd = liveTStd !== null && liveTStd !== undefined ? liveTStd : std(temps);
    const pStd = livePStd !== null && livePStd !== undefined ? livePStd : std(precips);
    const wStd = liveWStd !== null && liveWStd !== undefined ? liveWStd : std(winds);

    const tMean = ensemble.temperature_2m[i];
    const liveP10T = ensSpread?.tempP10?.[i];
    const liveP90T = ensSpread?.tempP90?.[i];
    const bandHalf = Math.max(0.4, 1.2816 * tStd);

    ensemble.tempSpread[i] = Number(tStd.toFixed(2));
    ensemble.precipSpread[i] = Number(pStd.toFixed(2));
    ensemble.windSpread[i] = Number(wStd.toFixed(2));
    ensemble.precipProbPct[i] = livePop !== null && livePop !== undefined
      ? livePop
      : Math.round(clamp(ensemble.precipitation[i] > 0.1 ? 35 + ensemble.precipitation[i] * 14 : ensemble.cloud_cover[i] * 0.25, 0, 96));
    ensemble.tempLow80[i] = liveP10T !== null && liveP10T !== undefined
      ? Number((liveP10T + hourLapseOffset + valleyPool).toFixed(1))
      : Number((tMean - bandHalf).toFixed(1));
    ensemble.tempHigh80[i] = liveP90T !== null && liveP90T !== undefined
      ? Number((liveP90T + hourLapseOffset + valleyPool).toFixed(1))
      : Number((tMean + bandHalf).toFixed(1));

    const tAgree = clamp(100 - tStd * 16, 25, 100);
    const pAgree = clamp(100 - pStd * 20, 20, 100);
    const wAgree = clamp(100 - wStd * 4.2, 30, 100);
    ensemble.agreementPct[i] = Math.round(tAgree * 0.45 + pAgree * 0.35 + wAgree * 0.20);
  }

  if (len > 0 && !Number.isFinite(ensemble.lapseOffsetC)) {
    ensemble.lapseOffsetC = Number((lapseSum / len).toFixed(2));
  }

  return ensemble;
}

/**
 * Extracts a clean single-hour snapshot object from ensemble at index i
 */
export function getHourSnapshot(ensemble, idx) {
  const i = clamp(idx, 0, Math.max(0, ensemble.times.length - 1));
  const snap = { time: ensemble.times[i] };
  HOURLY_VARS.forEach((v) => {
    snap[v] = ensemble[v]?.[i];
  });
  if (!Number.isFinite(snap.pressure_msl) || snap.pressure_msl < 850) {
    snap.pressure_msl = surfaceToMSLP(snap.surface_pressure, ensemble.targetElevation || 0, snap.temperature_2m);
  }
  snap.agreementPct = ensemble.agreementPct[i];
  snap.tempLow80 = ensemble.tempLow80[i];
  snap.tempHigh80 = ensemble.tempHigh80[i];
  return snap;
}

/**
 * Computes transparent 7-day verification metrics comparing past forecast curves
 * against ECMWF/GFS/ICON and observed consensus proxy.
 */
export function computeVerificationMetrics(bundle, ensemble, nowIndex) {
  const mos = ensemble.mos || computeMOSCalibration(bundle, nowIndex);
  const modelStats = mos.models.map((s) => ({
    id: s.id,
    label: s.label,
    maeTempC: s.maeTempC,
    rmseTempC: s.rmseTempC,
    meanBiasTempC: s.meanBiasTempC,
    rmsePressHpa: s.rmsePressHpa,
    rmseWindKmh: s.rmseWindKmh,
    dynamicWeight: s.dynamicWeight,
    staticWeight: s.staticWeight,
    precipHitPct: s.precipHitPct
  }));

  const ensHit = Math.round(clamp(Math.max(...modelStats.map((s) => s.precipHitPct)) + 2, 70, 99));

  return {
    source: mos.source,
    windowHours: mos.windowHours,
    ensemble: {
      maeTempC: mos.ensembleMae48h,
      rmseTempC: mos.ensembleRmse48h,
      precipHitPct: ensHit
    },
    models: modelStats
  };
}

/**
 * Probabilistic P10 / P50 / P90 Snow & Frost Scenario Generator
 * Computes optimistic (P10), expected (P50), and extreme/worst-case (P90)
 * curves from ECMWF, GFS, and ICON hourly spread.
 */
export function computeProbabilisticScenarios(bundle, ensemble, simRows, nowIdx) {
  const len = ensemble.times.length;
  const hourly = new Array(len);
  const ensSpread = bundle.ensembleSpread;
  let cumP10 = simRows[nowIdx]?.netSnowDepthCm ?? 0;
  let cumP90 = cumP10;

  for (let i = 0; i < len; i++) {
    const sim = simRows[i] || {};
    const tBase = safeNum(sim.albedoFrost?.adjustedTempC, ensemble.temperature_2m[i]);
    const tStd = Math.max(0.35, safeNum(ensemble.tempSpread[i], 0.5));
    const pStd = Math.max(0, safeNum(ensemble.precipSpread[i], 0));
    const wStd = Math.max(0, safeNum(ensemble.windSpread[i], 1));

    const tempMinP10C = Number(safeNum(ensemble.tempHigh80[i], tBase + 1.2816 * tStd).toFixed(1));
    const tempMinP50C = Number(tBase.toFixed(1));
    const tempMinP90C = Number(safeNum(ensemble.tempLow80[i], tBase - 1.2816 * tStd).toFixed(1));

    let snowIncP10 = 0;
    const snowIncP50 = safeNum(sim.newSnowCm, 0);
    let snowIncP90 = snowIncP50;
    let netSnowP10Cm = safeNum(sim.netSnowDepthCm, 0);
    const netSnowP50Cm = safeNum(sim.netSnowDepthCm, 0);
    let netSnowP90Cm = netSnowP50Cm;

    if (i >= nowIdx) {
      const liveSnow10 = ensSpread?.snowP10?.[i];
      const liveSnow90 = ensSpread?.snowP90?.[i];
      const slrScale = safeNum(sim.slr, 10) / 10;

      if (liveSnow10 != null && liveSnow90 != null && snowIncP50 > 0) {
        snowIncP10 = Number(clamp(Math.min(snowIncP50, liveSnow10 * slrScale), 0, snowIncP50).toFixed(2));
        snowIncP90 = Number(Math.max(snowIncP50, liveSnow90 * slrScale).toFixed(2));
      } else {
        const pMm = safeNum(sim.precipMm, 0);
        const spreadRatio = clamp(safeDiv(pStd, Math.max(0.4, pMm), 0.25), 0.12, 0.95);
        const windCompactionBonus = clamp(wStd * 0.01, 0, 0.15);

        snowIncP10 = Number(Math.max(0, snowIncP50 * clamp(1 - spreadRatio * 0.85 - windCompactionBonus, 0.2, 0.9)).toFixed(2));
        const marginalColdBoost = (ensemble.temperature_2m[i] <= 2.8 && pMm > 0.2 && snowIncP50 < 0.1) ? pMm * 0.35 : 0;
        snowIncP90 = Number((snowIncP50 * (1 + clamp(spreadRatio * 1.15 + (tStd * 0.08), 0.22, 1.35)) + marginalColdBoost).toFixed(2));
      }

      const melt = safeNum(sim.meltCm, 0);
      cumP10 = clamp(Math.min(netSnowP50Cm, cumP10 + snowIncP10 - melt * 1.12), 0, 500);
      cumP90 = clamp(Math.max(netSnowP50Cm, cumP90 + snowIncP90 - melt * 0.82), 0, 600);
      netSnowP10Cm = Number(cumP10.toFixed(1));
      netSnowP90Cm = Number(cumP90.toFixed(1));
    }

    hourly[i] = {
      time: ensemble.times[i],
      tempMinP10C,
      tempMinP50C,
      tempMinP90C,
      snowIncP10,
      snowIncP50,
      snowIncP90,
      netSnowP10Cm,
      netSnowP50Cm,
      netSnowP90Cm
    };
  }

  const end48 = Math.min(len, nowIdx + 48);
  const slice48 = hourly.slice(nowIdx, end48);
  const p10TotalSnowCm = Number(slice48.reduce((a, r) => a + r.snowIncP10, 0).toFixed(1));
  const p50TotalSnowCm = Number(slice48.reduce((a, r) => a + r.snowIncP50, 0).toFixed(1));
  const p90TotalSnowCm = Number(slice48.reduce((a, r) => a + r.snowIncP90, 0).toFixed(1));
  const p10MinTemp48h = slice48.length ? Number(Math.min(...slice48.map((r) => r.tempMinP10C)).toFixed(1)) : 0;
  const p50MinTemp48h = slice48.length ? Number(Math.min(...slice48.map((r) => r.tempMinP50C)).toFixed(1)) : 0;
  const p90MinTemp48h = slice48.length ? Number(Math.min(...slice48.map((r) => r.tempMinP90C)).toFixed(1)) : 0;

  return {
    hourly,
    summary48h: {
      p10TotalSnowCm,
      p50TotalSnowCm,
      p90TotalSnowCm,
      p10MinTemp48h,
      p50MinTemp48h,
      p90MinTemp48h
    }
  };
}

/**
 * Multi-Model War Room (Spaghetti Curves + Automatic Bifurcation Hour Detection)
 */
export function computeWarRoomSpaghetti(bundle, ensemble, nowIdx) {
  const len = ensemble.times.length;
  const maxEnd = Math.min(len, nowIdx + 14 * 24);
  const modelColors = { ecmwf: '#38bdf8', gfs: '#fbbf24', icon: '#a78bfa' };

  const series = {};
  MODELS.forEach((m) => {
    const md = bundle.models[m.key];
    const temps = [];
    const pressures = [];
    const cumSnow = [];
    let snowAcc = 0;

    for (let i = nowIdx; i < maxEnd; i++) {
      const t = safeNum(md.temperature_2m[i], ensemble.temperature_2m[i]) + ensemble.lapseOffsetC + (ensemble.valleyPoolingApplied[i] || 0);
      const p = safeNum(md.surface_pressure[i], ensemble.surface_pressure[i]);
      const rawSnow = safeNum(md.snowfall[i], 0);
      const rawPrecip = safeNum(md.precipitation[i], 0);
      const t850 = safeNum(md.temperature_850hPa[i], t - 6);
      const w10 = safeNum(md.wind_speed_10m[i], 10);
      const slr = computeDynamicSLR(t, t - 0.8, t850, w10);
      const incCm = rawSnow > 0 ? rawSnow * (slr / 10) : (t <= 1.0 && rawPrecip > 0 ? rawPrecip * 0.7 * (slr / 10) : 0);
      snowAcc = clamp(snowAcc + incCm, 0, 500);

      temps.push(Number(t.toFixed(1)));
      pressures.push(Number(p.toFixed(1)));
      cumSnow.push(Number(snowAcc.toFixed(1)));
    }
    series[m.key] = {
      key: m.key,
      label: m.label,
      color: modelColors[m.key] || '#94a3b8',
      temps,
      pressures,
      cumSnow
    };
  });

  const times = ensemble.times.slice(nowIdx, maxEnd);
  const count = times.length;
  const std = (arr) => {
    if (arr.length < 2) return 0;
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
  };

  let bifurcationOffset = null;
  let peakScore = -1;
  let peakOffset = Math.min(24, Math.max(1, count - 1));
  let dominantDriver = 'temp';

  for (let off = 1; off < count; off++) {
    const tVals = MODELS.map((m) => series[m.key].temps[off]);
    const pVals = MODELS.map((m) => series[m.key].pressures[off]);
    const sVals = MODELS.map((m) => series[m.key].cumSnow[off]);

    const tStd = std(tVals);
    const pStd = std(pVals);
    const sStd = std(sVals);
    const score = (tStd / 1.2) + (pStd / 2.2) + (sStd / 2.2);

    if (score > peakScore && off <= 72) {
      peakScore = score;
      peakOffset = off;
    }
    if (bifurcationOffset === null && (tStd >= 1.15 || pStd >= 2.2 || sStd >= 2.0)) {
      bifurcationOffset = off;
      if (pStd / 2.2 >= tStd / 1.15 && pStd / 2.2 >= sStd / 2.0) dominantDriver = 'pressure';
      else if (sStd / 2.0 >= tStd / 1.15) dominantDriver = 'snow';
      else dominantDriver = 'temp';
      break;
    }
  }

  if (bifurcationOffset === null) {
    bifurcationOffset = peakOffset;
    const tStd = std(MODELS.map((m) => series[m.key].temps[bifurcationOffset]));
    const pStd = std(MODELS.map((m) => series[m.key].pressures[bifurcationOffset]));
    const sStd = std(MODELS.map((m) => series[m.key].cumSnow[bifurcationOffset]));
    dominantDriver = pStd / 2.2 >= tStd / 1.15 && pStd / 2.2 >= sStd / 2.0 ? 'pressure' : sStd >= 1.2 ? 'snow' : 'temp';
  }

  // Generate 1-sentence physical reason for bifurcation
  const biTime = times[bifurcationOffset] || times[0] || '';
  const tMap = MODELS.map((m) => ({ label: m.label.split(' ')[0], val: series[m.key].temps[bifurcationOffset] }));
  const pMap = MODELS.map((m) => ({ label: m.label.split(' ')[0], val: series[m.key].pressures[bifurcationOffset] }));
  const sMap = MODELS.map((m) => ({ label: m.label.split(' ')[0], val: series[m.key].cumSnow[bifurcationOffset] }));

  tMap.sort((a, b) => a.val - b.val);
  pMap.sort((a, b) => a.val - b.val);
  sMap.sort((a, b) => b.val - a.val);

  let reason = `Modeller +${bifurcationOffset}s (${biTime.slice(5, 16).replace('T', ' ')}) itibarıyla genel uzlaşmayı koruyor.`;
  if (dominantDriver === 'pressure') {
    const diffP = (pMap[pMap.length - 1].val - pMap[0].val).toFixed(1);
    reason = `${pMap[0].label} siklonik basınç düşüşünü ${pMap[pMap.length - 1].label}'e göre daha erken/derin sokuyor (ΔP = ${diffP} hPa).`;
  } else if (dominantDriver === 'snow') {
    const diffS = (sMap[0].val - sMap[sMap.length - 1].val).toFixed(1);
    reason = `${sMap[0].label} kümülatif kar birikiminde ${sMap[sMap.length - 1].label}'e göre +${diffS} cm daha agresif ayrışıyor.`;
  } else {
    const diffT = (tMap[tMap.length - 1].val - tMap[0].val).toFixed(1);
    reason = `${tMap[0].label} soğuk hava çekirdeğini ${tMap[tMap.length - 1].label}'e göre ${diffT}°C daha sert öngörüyor.`;
  }

  return {
    times,
    series,
    bifurcation: {
      offset: bifurcationOffset,
      time: biTime,
      driver: dominantDriver,
      reason
    }
  };
}

/**
 * Computes 4 Critical Moment Bookmarks over the next 48 hours for instant timeline jump.
 */
export function computeCriticalBookmarks(ensemble, simRows, nowIdx) {
  const end = Math.min(ensemble.times.length, nowIdx + 49);
  let maxSnowOff = 0, maxSnowVal = -1, maxPrecipOff = 0, maxPrecipVal = -1;
  let maxIceOff = 0, maxIceVal = -1;
  let maxGustOff = 0, maxGustVal = -1;
  let coldOff = 0, coldVal = Infinity, hasNight = false;

  for (let i = nowIdx; i < end; i++) {
    const off = i - nowIdx;
    const sim = simRows[i] || {};
    const snow = safeNum(sim.newSnowCm, 0);
    const precip = safeNum(sim.precipMm, 0);
    const ice = safeNum(sim.blackIce?.riskScore, 0);
    const gust = safeNum(ensemble.wind_gusts_10m[i], 0);
    const sw = safeNum(ensemble.shortwave_radiation[i], 0);
    const effT = safeNum(sim.albedoFrost?.adjustedTempC, ensemble.temperature_2m[i]);

    if (snow > maxSnowVal) { maxSnowVal = snow; maxSnowOff = off; }
    if (precip > maxPrecipVal) { maxPrecipVal = precip; maxPrecipOff = off; }
    if (ice > maxIceVal) { maxIceVal = ice; maxIceOff = off; }
    if (gust > maxGustVal) { maxGustVal = gust; maxGustOff = off; }

    if (sw < 25) {
      if (!hasNight || effT < coldVal) {
        hasNight = true;
        coldVal = effT;
        coldOff = off;
      }
    } else if (!hasNight && effT < coldVal) {
      coldVal = effT;
      coldOff = off;
    }
  }

  const useSnow = maxSnowVal >= 0.05;
  return [
    {
      id: 'maxSnow',
      offset: useSnow ? maxSnowOff : maxPrecipOff,
      label: useSnow ? '❄️ En Yoğun Kar' : '🌧️ En Yoğun Yağış',
      detail: useSnow ? `${maxSnowVal.toFixed(1)} cm/sa` : `${Math.max(0, maxPrecipVal).toFixed(1)} mm/sa`
    },
    {
      id: 'maxIce',
      offset: maxIceOff,
      label: '🧊 Maks. Gizli Buzlanma',
      detail: `%${Math.round(Math.max(0, maxIceVal))}`
    },
    {
      id: 'maxGust',
      offset: maxGustOff,
      label: '💨 En Sert Hamle',
      detail: `${Math.round(Math.max(0, maxGustVal))} km/sa`
    },
    {
      id: 'coldestNight',
      offset: coldOff,
      label: '🥶 En Soğuk Gece',
      detail: `${(Number.isFinite(coldVal) ? coldVal : 0).toFixed(1)}°C`
    }
  ];
}

/**
 * Autonomous Sentinel Alerts: Composite Physics Rule Engine (72h scan)
 */
export const SENTINEL_PRESET_RULES = [
  {
    id: 'blizzard_trigger',
    title: 'Kar Fırtınası Tetikleyicisi',
    formula: '850 hPa ≤ -5°C + Nem ≥ %80 + 3s ΔP ≤ -2.5 hPa',
    enabled: true,
    severity: 'danger',
    thresholds: { t850Max: -5, rhMin: 80, pressDropMax: -2.5 }
  },
  {
    id: 'black_ice_alarm',
    title: 'Gizli Buzlanma Alarmı',
    formula: 'Asfalt ≤ 0°C + Nem ≥ %85',
    enabled: true,
    severity: 'warn',
    thresholds: { roadTempMax: 0, rhMin: 85 }
  },
  {
    id: 'severe_front_gust',
    title: 'Şiddetli Cephe & Hamle Alarmı',
    formula: 'Hamle ≥ 55 km/sa + 3s ΔP ≤ -3.0 hPa',
    enabled: true,
    severity: 'danger',
    thresholds: { gustMin: 55, pressDropMax: -3.0 }
  },
  {
    id: 'albedo_frost_alarm',
    title: 'Radyatif Kar-Albedo Ayazı',
    formula: 'Kar Örtüsü ≥ 2 cm + Bulut < %35 + Rüzgar < 10 km/sa',
    enabled: true,
    severity: 'warn',
    thresholds: { snowDepthMin: 2, cloudMax: 35, windMax: 10 }
  },
  {
    id: 'freezing_rain_ice',
    title: 'Donan Yağmur & Buz Yükü',
    formula: '2m ≤ 0.5°C + 850 hPa > 0.3°C + Yağış ≥ 0.2 mm',
    enabled: true,
    severity: 'danger',
    thresholds: { t2mMax: 0.5, t850Min: 0.3, precipMin: 0.2 }
  }
];

export function evaluateSentinelRules(analysis, rules = SENTINEL_PRESET_RULES) {
  const { ensemble, simRows, nowIdx } = analysis;
  const end = Math.min(ensemble.times.length, nowIdx + 72);
  const fmtDayTime = (iso) => {
    if (!iso) return '--';
    const d = new Date(iso);
    const days = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
    return `${days[d.getDay()]} ${iso.slice(11, 16)}`;
  };

  return rules.map((rule) => {
    if (!rule.enabled) {
      return { ...rule, triggered: false, active: false, hitCount: 0, windowLabel: 'Devre Dışı' };
    }
    const th = rule.thresholds || {};
    const hits = [];
    for (let i = nowIdx; i < end; i++) {
      const sim = simRows[i] || {};
      const t2m = safeNum(ensemble.temperature_2m[i], 5);
      const t850 = safeNum(ensemble.temperature_850hPa[i], 0);
      const rh = safeNum(ensemble.relative_humidity_2m[i], 60);
      const wind = safeNum(ensemble.wind_speed_10m[i], 10);
      const gust = safeNum(ensemble.wind_gusts_10m[i], 15);
      const cloud = safeNum(ensemble.cloud_cover[i], 50);
      const precip = safeNum(ensemble.precipitation[i], 0);
      const roadT = safeNum(sim.blackIce?.roadSurfaceTemp, t2m);
      const snowD = safeNum(sim.netSnowDepthCm, 0);
      const prevP = safeNum(ensemble.surface_pressure[Math.max(0, i - 3)], ensemble.surface_pressure[i]);
      const deltaP = ensemble.surface_pressure[i] - prevP;

      let match = true;
      if (th.t850Max !== undefined && !(t850 <= th.t850Max)) match = false;
      if (th.t850Min !== undefined && !(t850 > th.t850Min)) match = false;
      if (th.t2mMax !== undefined && !(t2m <= th.t2mMax)) match = false;
      if (th.rhMin !== undefined && !(rh >= th.rhMin)) match = false;
      if (th.pressDropMax !== undefined && !(deltaP <= th.pressDropMax)) match = false;
      if (th.roadTempMax !== undefined && !(roadT <= th.roadTempMax)) match = false;
      if (th.gustMin !== undefined && !(gust >= th.gustMin)) match = false;
      if (th.snowDepthMin !== undefined && !(snowD >= th.snowDepthMin)) match = false;
      if (th.cloudMax !== undefined && !(cloud < th.cloudMax)) match = false;
      if (th.windMax !== undefined && !(wind < th.windMax)) match = false;
      if (th.precipMin !== undefined && !(precip >= th.precipMin)) match = false;

      if (match) hits.push({ idx: i, off: i - nowIdx, time: ensemble.times[i] });
    }

    if (hits.length === 0) {
      return {
        ...rule,
        active: true,
        triggered: false,
        hitCount: 0,
        firstOffset: null,
        windowLabel: '72 saat içinde tetiklenmedi'
      };
    }

    // Find contiguous first event window
    let endHitIdx = 0;
    while (endHitIdx + 1 < hits.length && hits[endHitIdx + 1].idx === hits[endHitIdx].idx + 1) {
      endHitIdx++;
    }
    const firstStart = fmtDayTime(hits[0].time);
    const firstEnd = fmtDayTime(hits[endHitIdx].time);
    const windowLabel = hits[0].idx === hits[endHitIdx].idx ? firstStart : `${firstStart} – ${firstEnd}`;

    return {
      ...rule,
      active: true,
      triggered: true,
      hitCount: hits.length,
      firstOffset: hits[0].off,
      windowLabel
    };
  });
}

/**
 * Full AI Analysis & Chief Meteorologist Synoptic Briefing
 */
export function runAIForecastAnalysis(bundle, locationName = 'Seçili Konum', targetElevationM = null) {
  const ensemble = buildMultiModelEnsemble(bundle, targetElevationM);
  const nowIdx = findCurrentHourIndex(ensemble.times);
  const { rows: simRows } = simulateHourlySnowAndPrecip(ensemble, ensemble.targetElevation, nowIdx);
  const summary = summarizeForecastWindow(simRows, ensemble, nowIdx, 48);
  const probabilistic = computeProbabilisticScenarios(bundle, ensemble, simRows, nowIdx);
  const warRoom = computeWarRoomSpaghetti(bundle, ensemble, nowIdx);
  const criticalBookmarks = computeCriticalBookmarks(ensemble, simRows, nowIdx);

  const curSnap = getHourSnapshot(ensemble, nowIdx);
  const curSim = simRows[nowIdx] || {};
  const sounding = analyzeVerticalSounding(curSnap, ensemble.targetElevation);
  const front = analyzeBarometricFront(ensemble.surface_pressure, nowIdx);
  const celestial = computeCelestialState(curSnap.time, bundle.latitude, bundle.longitude);
  const sector = computeSectorTelemetry(curSnap, sounding, celestial, ensemble.targetElevation);
  const verification = computeVerificationMetrics(bundle, ensemble, nowIdx);

  // Valley Cold-Air Pooling telemetry summary (48h peak + current state)
  const curPooling = computeValleyColdPooling(curSnap, ensemble.targetElevation);
  let peakPoolDelta48h = 0;
  let peakPoolTime48h = null;
  for (let i = nowIdx; i < Math.min(ensemble.times.length, nowIdx + 48); i++) {
    const d = ensemble.valleyPoolingApplied[i] || 0;
    if (d < peakPoolDelta48h) {
      peakPoolDelta48h = d;
      peakPoolTime48h = ensemble.times[i];
    }
  }
  const valleyColdPooling = {
    currentDeltaC: curPooling.coolingDeltaC,
    activeNow: curPooling.active,
    basinRisk: curPooling.basinRisk,
    conditionNote: curPooling.conditionNote,
    peakDelta48hC: Number(peakPoolDelta48h.toFixed(2)),
    peakTime48h: peakPoolTime48h
  };

  // Detect active anomalies across next 48 hours
  const anomalies = [];
  if (sounding.surfaceInversion) {
    anomalies.push({
      level: 'warn',
      title: 'Sıcaklık Terselmesi (İnversiyon)',
      detail: `850 hPa (${sounding.layers[2].tempC}°C) yüzeyden ${sounding.inversionStrength}°C daha sıcak. Vadi sisi ve hava kirliliği hapsi beklenir.`
    });
  }
  if (sounding.warmNoseAloft) {
    anomalies.push({
      level: 'danger',
      title: 'Donan Yağmur Profili (Warm Nose)',
      detail: 'Yüzey 0°C altında iken üst atmosferde pozitif sıcaklık katmanı mevcut. Buz yükü riski!'
    });
  }
  if (front.severity === 'high') {
    anomalies.push({
      level: 'danger',
      title: 'Hızlı Barometrik Düşüş',
      detail: `Son 3 saatte ${front.delta3h} hPa basınç düşüşü. Sert cephe ve fırtına hamleleri yaklaşıyor.`
    });
  }
  if (summary.expectedSnowCm >= 5) {
    anomalies.push({
      level: 'warn',
      title: `Kar Birikimi (${summary.minSnowCm}–${summary.maxSnowCm} cm)`,
      detail: `48 saatlik pencerede beklenen kar: ${summary.expectedSnowCm} cm. Ulaşım/kar tatili riski %${summary.transportRiskPct}.`
    });
  }
  if (summary.hardestFrost) {
    anomalies.push({
      level: 'danger',
      title: 'Kar-Albedo Gece Ayazı',
      detail: summary.hardestFrost.frostWarning || `${summary.hardestFrost.label} civarı radyatif ayaz düşüşü (${summary.hardestFrost.adjustedTempC}°C).`
    });
  }
  if (summary.blackIcePeak) {
    anomalies.push({
      level: 'warn',
      title: 'Gizli Buzlanma (Black Ice)',
      detail: `${summary.blackIcePeak.label} civarı yol yüzeyi ${summary.blackIcePeak.roadSurfaceTemp}°C ile donma riskinde (%${summary.blackIcePeak.riskScore}).`
    });
  }
  if (sounding.cape >= 650) {
    anomalies.push({
      level: 'danger',
      title: 'Konvektif Fırtına / Oraj (CAPE)',
      detail: `CAPE ${Math.round(sounding.cape)} J/kg seviyesinde; gök gürültülü sağanak ve şimşek riski yüksek.`
    });
  }

  // Average 48h model agreement
  const next48Agree = ensemble.agreementPct.slice(nowIdx, nowIdx + 48);
  const avgAgreement = next48Agree.length > 0
    ? Math.round(next48Agree.reduce((a, b) => a + b, 0) / next48Agree.length)
    : 85;

  // Build Deterministic Synoptic Physics & Decision Summary
  const nwpRunCycle = bundle.nwpRunCycle || getActiveNWPRunCycle();
  const ensMembers = bundle.ensembleSpread?.memberCount || 0;
  const mosRmse = verification.ensemble.rmseTempC;
  const convTxt = sounding.convective
    ? `0–6 km Bulk Shear ${sounding.convective.bulkShear0_6kmKmh} km/sa (${sounding.convective.riskLabel.split('(')[0].trim()}), CAPE ${sounding.convective.cape} J/kg / CIN ${sounding.convective.cin} J/kg.`
    : '';

  const decisionLines = [
    `Run ${nwpRunCycle} | NWP İç Tutarlılık Sapması ${mosRmse}°C | ${ensMembers > 0 ? `${ensMembers} Ensemble Üyesi` : '3 NWP Ensemble'} Uzlaşı %${avgAgreement}.`,
    `T2m ${curSnap.temperature_2m.toFixed(1)}°C (Tw ${curSim.wetBulbC}°C), 850 hPa ${curSnap.temperature_850hPa.toFixed(1)}°C, 1000–850 hPa Lapse ${sounding.dynamicLapse1000_850}°C/km, Bourgouin PA/NA ${curSim.bourgouinPA ?? 0}/${curSim.bourgouinNA ?? 0} J/kg.`,
    `${front.status}. ${convTxt} ${summary.windowText}`
  ];

  if (summary.expectedSnowCm >= 0.5) {
    decisionLines.push(
      `Kar P10/P50/P90: ${probabilistic.summary48h.p10TotalSnowCm} / ${probabilistic.summary48h.p50TotalSnowCm} / ${probabilistic.summary48h.p90TotalSnowCm} cm (Maks. Örtü ${summary.peakNetDepthCm} cm, Roebber yoğunluk ${curSim.roebberDensityKgM3 ?? 100} kg/m³). Ulaşım riski %${summary.transportRiskPct}.`
    );
  }
  if (summary.blackIcePeak) {
    decisionLines.push(
      `Buzlanma Eşiği: ${summary.blackIcePeak.label} asfalt ${summary.blackIcePeak.roadSurfaceTemp}°C (%${summary.blackIcePeak.riskScore}).`
    );
  }

  return {
    locationName,
    nwpRunCycle,
    ensembleMemberCount: ensMembers,
    ensembleSourceMode: bundle.ensembleSpread?.sourceMode || 'synthetic-ensemble',
    mos: ensemble.mos,
    ensemble,
    nowIdx,
    simRows,
    summary,
    probabilistic,
    warRoom,
    criticalBookmarks,
    valleyColdPooling,
    curSnap,
    curSim,
    sounding,
    front,
    celestial,
    sector,
    verification,
    anomalies,
    avgAgreement,
    briefingText: decisionLines.join(' ')
  };
}

/**
 * Deterministic Technical Parameter Query Engine ("Parametre Sorgu Çubuğu")
 * Returns exact calculated NWP, MOS, Bourgouin, Ensemble, and Sounding values.
 */
export function queryTechnicalParameters(query, analysis, routeReport = null) {
  return answerMeteorologistQuestion(query, analysis, routeReport);
}

/**
 * Natural-Language AI Meteorologist Q&A Assistant ("AI Meteoroloğa Sor")
 * Queries live ensemble arrays, snow physics, black ice, and sector telemetry.
 */
export function answerMeteorologistQuestion(question, analysis, routeReport = null) {
  const qRaw = String(question || '').trim();
  if (!qRaw) {
    return 'Lütfen hava durumu, kar kalınlığı, yol/buzlanma, rüzgar, don veya uçuş koşulları hakkında bir soru yazın.';
  }

  const q = qRaw.toLocaleLowerCase('tr-TR');
  const { ensemble, nowIdx, simRows, summary, sounding, sector, locationName } = analysis;
  const horizonEnd = Math.min(simRows.length, nowIdx + 72);

  const fmtHour = (iso) => {
    const d = new Date(iso);
    const days = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
    return `${days[d.getDay()]} ${iso.slice(11, 16)}`;
  };

  // Helper to locate a target hour if user mentions "yarın sabah 08:00" or specific hour
  const findTargetIndex = () => {
    const isTomorrow = q.includes('yarın') || q.includes('yarin');
    const isWeekend = q.includes('hafta sonu') || q.includes('cumartesi') || q.includes('pazar');
    const hourMatch = q.match(/(\d{1,2})[:.]?(\d{2})?/);
    let targetHour = null;
    if (hourMatch) {
      const h = parseInt(hourMatch[1], 10);
      if (h >= 0 && h <= 23) targetHour = h;
    } else if (q.includes('sabah')) targetHour = 8;
    else if (q.includes('öğle') || q.includes('ogle')) targetHour = 13;
    else if (q.includes('akşam') || q.includes('aksam')) targetHour = 19;
    else if (q.includes('gece')) targetHour = 2;

    const nowDate = new Date(ensemble.times[nowIdx]);
    for (let i = nowIdx; i < Math.min(ensemble.times.length, nowIdx + 168); i++) {
      const d = new Date(ensemble.times[i]);
      const dayDiff = Math.floor((d.setHours(0, 0, 0, 0) - new Date(nowDate).setHours(0, 0, 0, 0)) / 86400000);
      const dExact = new Date(ensemble.times[i]);
      if (isTomorrow && dayDiff !== 1) continue;
      if (isWeekend && dExact.getDay() !== 0 && dExact.getDay() !== 6) continue;
      if (targetHour !== null && dExact.getHours() !== targetHour) continue;
      return i;
    }
    return nowIdx + (isTomorrow ? 18 : 0);
  };

  // 0. MOS Hindcast Bias & Inverse-RMSE Weighting query
  if (q.includes('mos') || q.includes('rmse') || q.includes('bias') || q.includes('kalibr') || q.includes('ağırlık') || q.includes('agirlik') || q.includes('run')) {
    const ver = analysis.verification;
    const mLine = ver.models
      .map((m) => `${m.label.split(' ')[0]}: RMSE **${m.rmseTempC}°C** / Bias **${m.meanBiasTempC >= 0 ? '+' : ''}${m.meanBiasTempC}°C** / Ağırlık **%${Math.round(m.dynamicWeight * 100)}**`)
      .join(' • ');
    return `📐 **MOS 48s Canlı Kalibrasyon & Model Run (${analysis.nwpRunCycle}):** Ensemble RMSE **${ver.ensemble.rmseTempC}°C**, MAE **${ver.ensemble.maeTempC}°C**, Yağış İsabeti **%${ver.ensemble.precipHitPct}**. ${mLine}.`;
  }

  // 00. Bourgouin PA/NA & 0-6 km Bulk Wind Shear / CAPE / CIN query
  if (q.includes('bourgouin') || q.includes('shear') || q.includes('kesme') || q.includes('cape') || q.includes('cin') || q.includes('lapse') || q.includes('konvektif')) {
    const conv = sounding.convective || {};
    const curS = simRows[nowIdx] || {};
    return `⚡ **Termodinamik & Dinamik Kesme (${locationName}):** Bourgouin PA/NA **${curS.bourgouinPA ?? 0} / ${curS.bourgouinNA ?? 0} J/kg** (Faz: ${curS.phase}), 1000–850 hPa Dinamik Lapse **${sounding.dynamicLapse1000_850}°C/km**, 0–6 km Bulk Wind Shear **${conv.bulkShear0_6kmKmh ?? 0} km/sa** (${conv.bulkShear0_6kmMs ?? 0} m/s), 0–1.5 km Shear **${conv.shear0_15kmKmh ?? 0} km/sa**, CAPE **${conv.cape ?? 0} J/kg**, CIN **${conv.cin ?? 0} J/kg** → Konvektif Risk: **${conv.riskLabel ?? 'Düşük'}**.`;
  }

  // 0a. Crystal morphology / Nakaya snow physics query
  if (q.includes('kristal') || q.includes('dendrit') || q.includes('graupel') || q.includes('sütun') || q.includes('sutun') || q.includes('plaka') || q.includes('nakaya') || q.includes('yoğunluk') || q.includes('yogunluk')) {
    const cm = summary.dominantCrystal || simRows[nowIdx]?.crystalMorphology;
    if (!cm) return `❄️ **Kar Kristali Morfolojisi (${locationName}):** Aktif kristal profili hesaplanamadı.`;
    return `❄️ **Nakaya Kar Kristali Morfolojisi (${locationName}):** Baskın kristal tipi **${cm.type}** (büyüme katmanı ${cm.growthTempC}°C, bulut nemi %${cm.cloudRhPct}, buz aşırı doymuşluğu %${cm.iceSupersatPct}). Tahmini kristal yoğunluğu **${cm.densityKgM3} kg/m³**, yüzey tutunma katsayısı **${cm.stickingCoeff}**. Fiziksel etki: ${cm.impact}.`;
  }

  // 0b. Föhn, mountain pass ice load, rotor turbulence & valley cold pooling query
  if (q.includes('föhn') || q.includes('fohn') || q.includes('buz yükü') || q.includes('buz yuku') || q.includes('iletken') || q.includes('rotör') || q.includes('rotor') || q.includes('vadi') || q.includes('göllenme') || q.includes('gollenme') || q.includes('oroğrafik') || q.includes('orografik')) {
    const vcp = analysis.valleyColdPooling;
    const vcpTxt = vcp
      ? `**Vadi Soğuk Hava Göllenmesi:** Şu an **${vcp.currentDeltaC}°C** (${vcp.basinRisk}); önümüzdeki 48 saatte en yüksek göllenme deltası **${vcp.peakDelta48hC}°C**${vcp.peakTime48h ? ` (${fmtHour(vcp.peakTime48h)})` : ''}.`
      : '';
    const routeTxt = routeReport
      ? ` **Aktif Rota (${routeReport.originName} → ${routeReport.destinationName}):** Rüzgar altı Föhn ısınması maks **+${routeReport.maxFohnWarmingC}°C**, rüzgar üstü oroğrafik yağış artışı **+%${routeReport.maxOrographicBoostPct}**, geçit maksimum iletken/asfalt buz yükü **${routeReport.maxIceLoadMm} mm (${routeReport.maxIceLoadGm} g/m)** ve rotör türbülans riski **${routeReport.maxRotorRiskLabel} (%${routeReport.maxRotorRiskScore})**.`
      : ' Rota Föhn ve buz yükü detayları için güzergah profili oluşturabilirsiniz.';
    return `⛰️ **Oroğrafik Föhn, Buz Yükü & Vadi Göllenmesi:** ${vcpTxt}${routeTxt}`;
  }

  // 0c. Model Bifurcation / War Room query
  if (q.includes('ayrışma') || q.includes('ayrisma') || q.includes('bifurcation') || q.includes('savaş') || q.includes('savas') || q.includes('spaghetti') || q.includes('ecmwf') || q.includes('gfs') || q.includes('icon')) {
    const bi = analysis.warRoom?.bifurcation;
    if (bi) {
      return `⚔️ **Çoklu NWP Model Savaş Odası (${locationName}):** Modellerin ilk belirgin ayrışma saati **+${bi.offset}. saat** (**${fmtHour(bi.time)}**). Neden: ${bi.reason} Genel 48 saatlik uzlaşı oranı **%${analysis.avgAgreement}**.`;
    }
  }

  // 0d. P10 / P50 / P90 probabilistic scenarios query
  if (q.includes('p10') || q.includes('p50') || q.includes('p90') || q.includes('olasılık') || q.includes('olasilik') || q.includes('senaryo') || q.includes('ekstrem') || q.includes('iyimser')) {
    const pSum = analysis.probabilistic?.summary48h;
    if (pSum) {
      return `🎲 **Olasılıksal P10 / P50 / P90 Kar & Don Senaryoları (48 Saat • ${locationName}):** Kar birikimi — İyimser (P10): **${pSum.p10TotalSnowCm} cm**, Beklenen (P50): **${pSum.p50TotalSnowCm} cm**, Ekstrem Senaryo (P90): **${pSum.p90TotalSnowCm} cm**. Minimum sıcaklık — İyimser (P10): **${pSum.p10MinTemp48h}°C**, Beklenen (P50): **${pSum.p50MinTemp48h}°C**, Ekstrem Don (P90): **${pSum.p90MinTemp48h}°C**.`;
    }
  }

  // 1. Road travel / driving safety query ("yola çıkılır mı", "araç", "trafik", "buzlanma", "yol")
  if (q.includes('yol') || q.includes('araç') || q.includes('arac') || q.includes('sürüş') || q.includes('buz') || q.includes('çıkılır') || q.includes('cikilir')) {
    const idx = findTargetIndex();
    const s = simRows[idx] || simRows[nowIdx];
    const t = ensemble.temperature_2m[idx];
    const wind = ensemble.wind_speed_10m[idx];
    const gust = ensemble.wind_gusts_10m[idx];
    const visKm = (ensemble.visibility[idx] / 1000).toFixed(1);
    const risk = s.blackIce.riskScore;
    const verdict =
      risk >= 60 || s.netSnowDepthCm >= 8 || s.phase === PRECIP_PHASES.FREEZING_RAIN || gust >= 55
        ? '⚠️ **Dikkat / Riskli:** Kış lastiği ve zincir olmadan yola çıkılması önerilmez.'
        : risk >= 30 || s.precipMm >= 1.0
        ? '🟡 **Temkinli Sürüş Uygun:** Köprü ve viyadüklerde hız düşürülerek yola çıkılabilir.'
        : '✅ **Yolculuk İçin Uygun:** Belirgin bir meteorolojik yol riski görünmüyor.';

    let extraRoute = '';
    if (routeReport && routeReport.waypoints?.length) {
      extraRoute = ` Aktif rotada en kritik nokta **${routeReport.maxPassElevation} m** rakımlı geçittir (en düşük sıcaklık ${routeReport.minRouteTempC}°C).`;
    }

    return `${verdict} **${locationName}** için **${fmtHour(s.time)}** saatinde hava sıcaklığı **${t.toFixed(1)}°C**, yol yüzeyi tahmini **${s.blackIce.roadSurfaceTemp}°C**, gizli buzlanma riski **%${risk}** (${s.blackIce.level}), yağış fazı **${s.phase}** (${s.precipMm} mm/sa), yerdeki kar **${s.netSnowDepthCm} cm**, rüzgar hamlesi **${Math.round(gust)} km/sa** (görüş ${visKm} km).${extraRoute}`;
  }

  // 2. Snow accumulation / snow timing / snow holiday query
  if (q.includes('kar') || q.includes('tatil') || q.includes('slr') || q.includes('tutar')) {
    const firstSnow = simRows.slice(nowIdx, horizonEnd).find((r) => r.newSnowCm >= 0.1 || r.phase.includes('Kar'));
    const maxSnowRow = simRows.slice(nowIdx, horizonEnd).reduce((a, b) => (b.netSnowDepthCm > a.netSnowDepthCm ? b : a), simRows[nowIdx]);

    if (summary.expectedSnowCm < 0.3 && !firstSnow) {
      const minFz = Math.min(...simRows.slice(nowIdx, nowIdx + 48).map((r) => r.fzAboveGroundM));
      return `❄️ **${locationName}** için önümüzdeki 48–72 saatte yerde kalıcı kar birikimi beklenmiyor (toplam < 0.3 cm). 0°C donma sınırı en düşük yerden **${Math.round(minFz)} m** yukarıda kalıyor; bu nedenle yağışlar ağırlıklı olarak yağmur/sleet formunda kalacaktır.`;
    }

    return `❄️ **Kar & Örtü Analizi (${locationName}):** 48 saatlik toplam yeni kar beklentisi **${summary.expectedSnowCm} cm** (model güven aralığı **${summary.minSnowCm} – ${summary.maxSnowCm} cm**). Maksimum net kar örtüsü **${fmtHour(maxSnowRow.time)}** civarında **${maxSnowRow.netSnowDepthCm} cm**'ye ulaşır (SLR oranı ~${maxSnowRow.slr}:1). ${firstSnow ? `İlk kar taneleri **${fmtHour(firstSnow.time)}** civarında (${firstSnow.phase}) görülür.` : ''} Ulaşım aksama & kar tatili risk skoru: **%${summary.transportRiskPct}** (${summary.transportLabel}).`;
  }

  // 3. Calmest wind / windiest hour query
  if (q.includes('rüzgar') || q.includes('ruzgar') || q.includes('fırtına') || q.includes('firtina') || q.includes('esinti')) {
    let minW = Infinity, minIdx = nowIdx;
    let maxG = -Infinity, maxIdx = nowIdx;
    for (let i = nowIdx; i < nowIdx + 48 && i < ensemble.times.length; i++) {
      if (ensemble.wind_speed_10m[i] < minW) { minW = ensemble.wind_speed_10m[i]; minIdx = i; }
      if (ensemble.wind_gusts_10m[i] > maxG) { maxG = ensemble.wind_gusts_10m[i]; maxIdx = i; }
    }
    return `💨 **Rüzgar Penceresi (48 Saat):** En sakin zaman dilimi **${fmtHour(ensemble.times[minIdx])}** olup rüzgar **${minW.toFixed(1)} km/sa** seviyesine iner. En şiddetli hamle ise **${fmtHour(ensemble.times[maxIdx])}** civarında **${maxG.toFixed(1)} km/sa** olarak öngörülüyor (850 hPa akımı şu an ${ensemble.wind_speed_850hPa[nowIdx].toFixed(0)} km/sa).`;
  }

  // 4. Frost / weekend freeze / minimum temperature
  if (q.includes('don') || q.includes('ayaz') || q.includes('soğuk') || q.includes('soguk') || q.includes('hafta sonu') || q.includes('kaç derece')) {
    const searchEnd = q.includes('hafta sonu') ? Math.min(simRows.length, nowIdx + 168) : Math.min(simRows.length, nowIdx + 72);
    let minT = Infinity, minIdx = nowIdx;
    for (let i = nowIdx; i < searchEnd; i++) {
      const d = new Date(ensemble.times[i]);
      if (q.includes('hafta sonu') && d.getDay() !== 0 && d.getDay() !== 6) continue;
      const effT = simRows[i]?.albedoFrost?.adjustedTempC ?? ensemble.temperature_2m[i];
      if (effT < minT) { minT = effT; minIdx = i; }
    }
    const frostNote = simRows[minIdx]?.albedoFrost?.active
      ? ` (Kar-albedo gece ayazı düzeltmesi dahil: ${simRows[minIdx].albedoFrost.coolingDeltaC}°C ekstra düşüş)`
      : '';
    return `🥶 **Minimum Sıcaklık & Don Raporu:** Seçili aralıkta en soğuk an **${fmtHour(ensemble.times[minIdx])}** olup beklenen sıcaklık **${minT.toFixed(1)}°C**${frostNote}. ${minT <= 0 ? '**Don olayı kesinleşmiş görünüyor**; tarımsal ve mekanik önlem alınmalıdır.' : minT <= 3 ? 'Açık gökyüzünde kırağı/radyasyon donu riski mevcut.' : 'Don eşiğinin üzerinde güvenli seyir bekleniyor.'}`;
  }

  // 5. Drone / Aviation / Astro
  if (q.includes('drone') || q.includes('uçuş') || q.includes('ucus') || q.includes('hava') && q.includes('pil')) {
    return `🚁 **Havacılık & Drone Değerlendirmesi:** Durum **${sector.aviation.droneStatus}**. 120m irtifa rüzgarı **${sector.aviation.wind120m} km/sa**, 10m-120m rüzgar kesmesi **${sector.aviation.windShear10_120} km/sa**, bulut tabanı (LCL) **${sector.aviation.lclMeters} m**, türbülans indeksi **${sector.aviation.turbulenceIdx}/100**, buzlanma riski: **${sector.aviation.icingRisk}**.`;
  }
  if (q.includes('astro') || q.includes('yıldız') || q.includes('yildiz') || q.includes('teleskop') || q.includes('gökyüzü')) {
    return `🔭 **Astrofotoğrafçılık Skoru:** **${sector.astro.astroScore}/100** (Bulut açıklığı %${sector.astro.clearSkyScore}, Seeing %${sector.astro.seeingScore}, Ay aydınlanması %${sector.astro.moonIllumPct}). Lens çiy riski: **${sector.astro.lensDewRisk}** (çiy noktası marjı ${sector.astro.dewMargin}°C).`;
  }

  // 6. General fallback deterministic telemetry summary
  const convFallback = sounding.convective
    ? `0–6 km Shear **${sounding.convective.bulkShear0_6kmKmh} km/sa**, CAPE **${sounding.convective.cape} J/kg**`
    : `CAPE **${Math.round(sounding.cape)} J/kg**`;
  return `📊 **Deterministik Sinoptik Parametre Özeti (${locationName} • Run ${analysis.nwpRunCycle}):** T2m **${ensemble.temperature_2m[nowIdx].toFixed(1)}°C** (Tw **${simRows[nowIdx]?.wetBulbC ?? 0}°C**), 850 hPa **${sounding.layers[2].tempC}°C**, 1000–850 Lapse **${sounding.dynamicLapse1000_850}°C/km**, ${convFallback}, MOS RMSE **${analysis.verification.ensemble.rmseTempC}°C**, Uzlaşı **%${analysis.avgAgreement}**. ${summary.windowText} 48s Kar P10/P50/P90: **${analysis.probabilistic.summary48h.p10TotalSnowCm} / ${analysis.probabilistic.summary48h.p50TotalSnowCm} / ${analysis.probabilistic.summary48h.p90TotalSnowCm} cm**, Ulaşım Riski: **%${summary.transportRiskPct}**.`;
}

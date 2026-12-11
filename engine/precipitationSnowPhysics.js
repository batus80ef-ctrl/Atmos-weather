/**
 * @file engine/precipitationSnowPhysics.js
 * Wet-Bulb & freezing-level precipitation phase discriminator,
 * Dynamic Snow-to-Liquid Ratio (SLR) with wind-compaction correction,
 * Hourly accumulation/melt mass balance, Snow-Albedo nighttime radiative cooling,
 * Precipitation window analyzer, and Transport / Snow-Holiday Risk Score.
 */

import { clamp, safeDiv, safeNum } from '../services/weatherService.js';
import { computeWetBulb, analyzeBlackIce } from './atmosphericPhysics.js';

export const PRECIP_PHASES = {
  NONE: 'Yağış Yok',
  DRY_SNOW: 'Kuru Kar',
  WET_SNOW: 'Islak / Lapa Kar',
  SLEET: 'Karla Karışık Yağmur (Sleet)',
  FREEZING_RAIN: 'Donan Yağmur (Freezing Rain)',
  RAIN: 'Yağmur'
};

/**
 * Bourgouin (2000) Vertical Energy Phase Discrimination Algorithm.
 * Integrates Positive Melting Energy Area (PA, J/kg) and Negative Refreezing Area (NA, J/kg)
 * across 1000 / 925 / 850 / 700 hPa temperature and Wet-Bulb (Tw) layers above elevationM.
 */
export function computeBourgouinPhase(hourData, elevationM = 0) {
  const precip = clamp(safeNum(hourData.precipitation, 0), 0, 200);
  const t2m = safeNum(hourData.temperature_2m, 5);
  const rh2m = clamp(safeNum(hourData.relative_humidity_2m, 70), 5, 100);
  const tw2m = computeWetBulb(t2m, rh2m);

  const t1000 = safeNum(hourData.temperature_1000hPa, t2m + elevationM * 0.0065);
  const t925 = safeNum(hourData.temperature_925hPa, t2m - 2.5);
  const t850 = safeNum(hourData.temperature_850hPa, t2m - 5);
  const t700 = safeNum(hourData.temperature_700hPa, t850 - 9);

  const rh925 = clamp(safeNum(hourData.relative_humidity_925hPa, rh2m * 0.95), 5, 100);
  const rh850 = clamp(safeNum(hourData.relative_humidity_850hPa, rh2m * 0.9), 5, 100);
  const rh700 = clamp(safeNum(hourData.relative_humidity_700hPa, rh850 * 0.82), 5, 100);

  const z1000 = safeNum(hourData.geopotential_height_1000hPa, 115);
  const z925 = safeNum(hourData.geopotential_height_925hPa, 765);
  const z850 = safeNum(hourData.geopotential_height_850hPa, 1450);
  const z700 = safeNum(hourData.geopotential_height_700hPa, 3000);

  const fzLevel = safeNum(hourData.freezing_level_height, elevationM + Math.max(0, t2m) * 154);
  const fzAboveGround = fzLevel - elevationM;

  if (precip < 0.05) {
    return {
      phase: PRECIP_PHASES.NONE,
      wetBulbC: tw2m,
      fzAboveGroundM: Math.round(fzAboveGround),
      snowFraction: 0,
      bourgouinPA: 0,
      bourgouinNA: 0
    };
  }

  // Build ordered column above ground
  const rawLevels = [
    { z: elevationM, t: t2m, tw: tw2m },
    { z: z1000, t: t1000, tw: computeWetBulb(t1000, rh2m) },
    { z: z925, t: t925, tw: computeWetBulb(t925, rh925) },
    { z: z850, t: t850, tw: computeWetBulb(t850, rh850) },
    { z: z700, t: t700, tw: computeWetBulb(t700, rh700) }
  ];

  const col = [rawLevels[0]];
  rawLevels.slice(1).forEach((lvl) => {
    if (lvl.z > elevationM + 30) col.push(lvl);
  });
  col.sort((a, b) => a.z - b.z);

  let PA = 0; // Melting energy (J/kg)
  let NA = 0; // Sub-warm-nose / boundary-layer refreezing energy (J/kg)
  const g = 9.81;

  for (let i = 0; i < col.length - 1; i++) {
    const a = col[i];
    const b = col[i + 1];
    const dz = Math.max(1, b.z - a.z);
    // Use wet-bulb blended with dry-bulb for evaporative cooling accuracy
    const effA = a.t * 0.45 + a.tw * 0.55;
    const effB = b.t * 0.45 + b.tw * 0.55;
    const avgE = (effA + effB) * 0.5;
    const avgTw = (a.tw + b.tw) * 0.5;

    if (avgE > 0) {
      PA += g * dz * (avgE / 273.15);
    } else if (avgTw < 0 && a.z < elevationM + 1400) {
      NA += g * dz * (-avgTw / 273.15);
    }
  }

  PA = Number(clamp(PA, 0, 1200).toFixed(1));
  NA = Number(clamp(NA, 0, 1200).toFixed(1));

  let phase = PRECIP_PHASES.RAIN;
  let snowFraction = 0;

  if (PA < 2.0 && tw2m <= 0.6) {
    if (tw2m <= -1.8) {
      phase = PRECIP_PHASES.DRY_SNOW;
      snowFraction = 1.0;
    } else {
      phase = PRECIP_PHASES.WET_SNOW;
      snowFraction = 0.88;
    }
  } else if (PA >= 2.0 && PA < 13.2) {
    if (NA >= 36 && t2m <= 1.2) {
      phase = PRECIP_PHASES.SLEET;
      snowFraction = 0.45;
    } else if (tw2m <= 0.7 && t2m <= 1.9) {
      phase = PRECIP_PHASES.WET_SNOW;
      snowFraction = 0.82;
    } else if (tw2m <= 2.1 && t2m <= 3.5) {
      phase = PRECIP_PHASES.SLEET;
      snowFraction = 0.4;
    }
  } else if (PA >= 13.2) {
    const naCrit = 56 + 0.66 * PA;
    if (t2m <= 0.4 && NA < naCrit) {
      phase = PRECIP_PHASES.FREEZING_RAIN;
      snowFraction = 0.08;
    } else if ((NA >= naCrit && t2m <= 1.8) || (tw2m <= 1.6 && t2m <= 3.0 && PA < 42)) {
      phase = PRECIP_PHASES.SLEET;
      snowFraction = 0.38;
    }
  }

  return {
    phase,
    wetBulbC: tw2m,
    fzAboveGroundM: Math.round(fzAboveGround),
    snowFraction,
    bourgouinPA: PA,
    bourgouinNA: NA
  };
}

/**
 * Classifies hourly precipitation phase using Bourgouin Vertical Energy Algorithm.
 */
export function classifyPrecipitationPhase(hourData, elevationM = 0) {
  return computeBourgouinPhase(hourData, elevationM);
}

/**
 * Roebber (2003) Fresh Snow Density (kg/m3) & Dynamic Snow-to-Liquid Ratio (SLR)
 * Combines wet-bulb thermal regime, cloud temperature, and wind-compaction.
 */
export function computeRoebberSnowDensity(tempC, wetBulbC, t850C, windKmh) {
  const effectiveT = clamp(wetBulbC * 0.6 + t850C * 0.4, -28, 5);
  let baseDensity = 100;

  if (effectiveT <= -14) {
    baseDensity = clamp(52 - (-14 - effectiveT) * 0.8, 44, 64);
  } else if (effectiveT <= -10) {
    baseDensity = 62 + ((effectiveT + 14) / 4) * 14;
  } else if (effectiveT <= -3) {
    baseDensity = 76 + ((effectiveT + 10) / 7) * 34;
  } else if (effectiveT <= 0.5) {
    baseDensity = 110 + ((effectiveT + 3) / 3.5) * 80;
  } else {
    baseDensity = clamp(190 + effectiveT * 28, 190, 290);
  }

  // Wind compaction & crystal fracturing above 18 km/h increases bulk snow density
  const w = clamp(safeNum(windKmh, 10), 0, 120);
  const windCompaction = w > 18 ? clamp(1 + (w - 18) * 0.011, 1, 1.48) : 1;
  const densityKgM3 = Math.round(clamp(baseDensity * windCompaction, 42, 320));
  const slr = Number(clamp(safeDiv(1000, densityKgM3, 10), 4, 24).toFixed(1));

  return { densityKgM3, slr };
}

export function computeDynamicSLR(tempC, wetBulbC, t850C, windKmh) {
  return computeRoebberSnowDensity(tempC, wetBulbC, t850C, windKmh).slr;
}

/**
 * Cloud Microphysics & Nakaya Snow Crystal Morphology Engine.
 * Classifies crystal habits using cloud-generation layer temperatures (850 hPa, 700 hPa, 2m),
 * relative humidity / ice supersaturation, and convective vertical instability.
 */
export function classifySnowCrystalMorphology(hourData, phaseInfo = null) {
  const t2m = safeNum(hourData.temperature_2m, 0);
  const t850 = safeNum(hourData.temperature_850hPa, t2m - 5);
  const t700 = safeNum(hourData.temperature_700hPa, t850 - 9);
  const rh2m = clamp(safeNum(hourData.relative_humidity_2m, 75), 5, 100);
  const rh850 = clamp(safeNum(hourData.relative_humidity_850hPa, rh2m * 0.92), 5, 100);
  const wind = clamp(safeNum(hourData.wind_speed_10m, 10), 0, 140);
  const cape = clamp(safeNum(hourData.cape, 0), 0, 6000);
  const showers = clamp(safeNum(hourData.showers, 0), 0, 100);

  // Dominant cloud crystal growth zone temperature (weighting 850 & 700 hPa saturated zones)
  const w850 = rh850 >= 65 ? 0.62 : 0.45;
  const w700 = rh850 >= 65 ? 0.28 : 0.35;
  const w2m = 1 - w850 - w700;
  const growthTempC = Number(clamp(t850 * w850 + t700 * w700 + t2m * w2m, -45, 12).toFixed(1));
  const cloudRhPct = Math.round(clamp(Math.max(rh850, rh2m * 0.92), 10, 100));

  // Approximate supersaturation over ice (%) using Clausius-Clapeyron water/ice ratio
  const esWater = 6.112 * Math.exp((17.67 * growthTempC) / Math.max(10, growthTempC + 243.5));
  const esIce = 6.112 * Math.exp((22.46 * growthTempC) / Math.max(10, growthTempC + 272.62));
  const iceSupersatPct = Number(
    clamp((safeDiv(esWater * (cloudRhPct / 100), esIce, 1) - 1) * 100, -15, 28).toFixed(1)
  );

  const convectiveGraupel =
    (cape >= 180 || showers >= 0.25 || (t850 - t700 >= 10.5 && cloudRhPct >= 75)) &&
    t2m >= -4.5 &&
    t2m <= 4.0;

  let type = 'Plaka Kristal';
  let shortLabel = 'Plaka';
  let densityKgM3 = 120;
  let stickingCoeff = 0.65;
  let slrFactor = 0.94;
  let impact = 'Sıkı paketlenme, kompakt kar tabakası';

  if (convectiveGraupel) {
    type = 'Graupel / Bulgur Kar';
    shortLabel = 'Graupel';
    densityKgM3 = Math.round(clamp(205 + (cape / 600) * 85 - Math.max(0, -t2m) * 7, 160, 320));
    stickingCoeff = Number(clamp(0.78 + (1 - Math.abs(t2m) / 5) * 0.14, 0.65, 0.95).toFixed(2));
    slrFactor = 0.78;
    impact = 'Konvektif riming: hızlı yüzey kaplama ve yüksek kayganlık';
  } else if (
    (growthTempC >= -16.5 && growthTempC <= -11.5 && cloudRhPct >= 72) ||
    (t850 >= -16 && t850 <= -12 && rh850 >= 74)
  ) {
    type = 'Dendrit / Yıldız Kristal';
    shortLabel = 'Dendrit';
    densityKgM3 = Math.round(clamp(46 + (100 - cloudRhPct) * 0.65 + wind * 0.45, 40, 95));
    stickingCoeff = Number(clamp(0.84 + (cloudRhPct - 70) * 0.004 - Math.max(0, wind - 22) * 0.005, 0.62, 0.96).toFixed(2));
    slrFactor = 1.22;
    impact = 'Yüksek SLR, kabarık yıldız kolları ve hızlı hacim artışı';
  } else if (growthTempC > -11.5 && growthTempC <= -3.8) {
    type = 'Sütun / İğne Kristal';
    shortLabel = 'Sütun/İğne';
    densityKgM3 = Math.round(clamp(105 + (growthTempC + 11.5) * 4.2 + wind * 0.5, 85, 155));
    stickingCoeff = Number(clamp(0.64 + (cloudRhPct - 60) * 0.003, 0.50, 0.80).toFixed(2));
    slrFactor = 0.98;
    impact = 'Orta yoğunluklu prizmatik kristal, dengeli tutunma';
  } else {
    type = 'Plaka Kristal';
    shortLabel = 'Plaka';
    densityKgM3 = growthTempC > -3.8
      ? Math.round(clamp(145 + (growthTempC + 3.8) * 12, 125, 215))
      : Math.round(clamp(92 + (-16.5 - growthTempC) * 2.2, 85, 140));
    stickingCoeff = Number(clamp(growthTempC > -3.8 ? 0.74 : 0.48, 0.40, 0.86).toFixed(2));
    slrFactor = growthTempC > -3.8 ? 0.86 : 0.94;
    impact = growthTempC > -3.8
      ? 'Sıcak sınırda sıkı paketlenen yoğun plaka kristaller'
      : 'Çok soğuk üst katmanda ince, sıkı paketlenen plaka kristaller';
  }

  const isSnowActive = phaseInfo ? phaseInfo.snowFraction > 0.05 : safeNum(hourData.precipitation, 0) >= 0.05 && t2m <= 3.5;

  return {
    type,
    shortLabel,
    densityKgM3,
    stickingCoeff,
    slrFactor,
    growthTempC,
    cloudRhPct,
    iceSupersatPct,
    isSnowActive,
    impact
  };
}

/**
 * Snow-Albedo Nighttime Radiative Cooling Adjustment.
 * When ground snow >= 2 cm and night cloud cover is low, high snow albedo + low-thermal-conductivity
 * air layer causes a sharp radiative frost drop.
 */
export function computeSnowAlbedoCooling(hourData, snowDepthCm) {
  const t2m = safeNum(hourData.temperature_2m, 0);
  const cloud = clamp(safeNum(hourData.cloud_cover, 50), 0, 100);
  const wind = clamp(safeNum(hourData.wind_speed_10m, 10), 0, 100);
  const swRad = clamp(safeNum(hourData.shortwave_radiation, 0), 0, 1200);
  const rh = clamp(safeNum(hourData.relative_humidity_2m, 70), 10, 100);

  const isNight = swRad < 25;
  if (!isNight || snowDepthCm < 2 || cloud > 55) {
    return {
      active: false,
      coolingDeltaC: 0,
      adjustedTempC: Number(t2m.toFixed(1)),
      frostWarning: null
    };
  }

  const depthFactor = clamp(Math.log1p(snowDepthCm) / Math.log1p(25), 0.35, 1.0);
  const clearFactor = clamp((60 - cloud) / 60, 0.1, 1.0);
  const calmFactor = clamp(1 - wind / 32, 0.2, 1.0);
  const dryAirFactor = clamp(1.15 - rh / 140, 0.55, 1.05);

  const coolingDeltaC = Number((-5.4 * depthFactor * clearFactor * calmFactor * dryAirFactor).toFixed(1));
  const adjustedTempC = Number((t2m + coolingDeltaC).toFixed(1));

  let frostWarning = null;
  if (coolingDeltaC <= -2.2) {
    frostWarning = `Kar Sonrası Sert Ayaz Düşüşü (${coolingDeltaC}°C ekstra radyatif soğuma → ${adjustedTempC}°C)`;
  }

  return {
    active: coolingDeltaC <= -1.2,
    coolingDeltaC,
    adjustedTempC,
    frostWarning
  };
}

/**
 * Runs hourly coupled snow mass-balance + phase + black ice + albedo cooling simulation
 * across an entire hourly ensemble series.
 */
export function simulateHourlySnowAndPrecip(hourlyEnsemble, elevationM = 0, startIndex = 0) {
  const len = hourlyEnsemble.times.length;
  const rows = new Array(len);

  // Initialize starting snow depth from model snow_depth (m -> cm)
  const initDepthCm = clamp(safeNum(hourlyEnsemble.snow_depth[startIndex], 0) * 100, 0, 400);
  let cumulativeDepthCm = initDepthCm;
  let totalNewSnowCm = 0;

  for (let i = 0; i < len; i++) {
    const h = {
      time: hourlyEnsemble.times[i],
      temperature_2m: hourlyEnsemble.temperature_2m[i],
      relative_humidity_2m: hourlyEnsemble.relative_humidity_2m[i],
      relative_humidity_925hPa: hourlyEnsemble.relative_humidity_925hPa?.[i] ?? 75,
      relative_humidity_850hPa: hourlyEnsemble.relative_humidity_850hPa?.[i] ?? 70,
      relative_humidity_700hPa: hourlyEnsemble.relative_humidity_700hPa?.[i] ?? 55,
      precipitation: hourlyEnsemble.precipitation[i],
      showers: hourlyEnsemble.showers?.[i] ?? 0,
      cape: hourlyEnsemble.cape?.[i] ?? 0,
      shortwave_radiation: hourlyEnsemble.shortwave_radiation[i],
      cloud_cover: hourlyEnsemble.cloud_cover[i],
      wind_speed_10m: hourlyEnsemble.wind_speed_10m[i],
      wind_gusts_10m: hourlyEnsemble.wind_gusts_10m[i],
      freezing_level_height: hourlyEnsemble.freezing_level_height[i],
      temperature_1000hPa: hourlyEnsemble.temperature_1000hPa?.[i],
      temperature_925hPa: hourlyEnsemble.temperature_925hPa?.[i],
      temperature_850hPa: hourlyEnsemble.temperature_850hPa[i],
      temperature_700hPa: hourlyEnsemble.temperature_700hPa[i],
      geopotential_height_1000hPa: hourlyEnsemble.geopotential_height_1000hPa?.[i],
      geopotential_height_925hPa: hourlyEnsemble.geopotential_height_925hPa?.[i],
      geopotential_height_850hPa: hourlyEnsemble.geopotential_height_850hPa?.[i],
      geopotential_height_700hPa: hourlyEnsemble.geopotential_height_700hPa?.[i],
      soil_moisture_0_to_1cm: hourlyEnsemble.soil_moisture_0_to_1cm?.[i] ?? 0.24,
      snow_depth: hourlyEnsemble.snow_depth[i]
    };

    const phaseInfo = classifyPrecipitationPhase(h, elevationM);
    const crystalMorphology = classifySnowCrystalMorphology(h, phaseInfo);
    const roebber = computeRoebberSnowDensity(h.temperature_2m, phaseInfo.wetBulbC, h.temperature_850hPa, h.wind_speed_10m);
    const slr = Number(clamp(roebber.slr * crystalMorphology.slrFactor, 4, 24).toFixed(1));

    // New snow (cm) = Snow-equivalent precip (mm) * (SLR / 10)
    const precipMm = clamp(safeNum(h.precipitation, 0), 0, 200);
    const snowWaterEqMm = precipMm * phaseInfo.snowFraction;
    const newSnowCm = Number((snowWaterEqMm * (slr / 10)).toFixed(2));

    // Surface Energy-Balance Melt: ground heat melt + air degree-hour melt + solar (1 - albedo) + rain-on-snow
    const tPos = Math.max(0, h.temperature_2m - 0.2);
    const tempMeltCm = tPos * 0.19;
    const groundWarmthMelt = cumulativeDepthCm > 0 && cumulativeDepthCm < 4 && h.temperature_2m > -1.5 ? 0.04 : 0;
    const snowAlbedo = newSnowCm > 0.2 ? 0.84 : 0.68;
    const solarMeltCm = (clamp(h.shortwave_radiation, 0, 1100) * (1 - snowAlbedo)) / 920;
    const rainOnSnowMm = phaseInfo.snowFraction < 0.3 ? precipMm : 0;
    const rainMeltCm = rainOnSnowMm * Math.max(0, h.temperature_2m) * 0.036;

    const totalMeltCm = cumulativeDepthCm > 0 ? (tempMeltCm + groundWarmthMelt + solarMeltCm + rainMeltCm) : 0;

    if (i >= startIndex) {
      cumulativeDepthCm = clamp(cumulativeDepthCm + newSnowCm - totalMeltCm, 0, 500);
      totalNewSnowCm += newSnowCm;
    } else {
      cumulativeDepthCm = clamp(safeNum(h.snow_depth, 0) * 100, 0, 400);
    }

    const albedoFrost = computeSnowAlbedoCooling(h, cumulativeDepthCm);
    const prevPrecip = i > 0 ? safeNum(hourlyEnsemble.precipitation[i - 1], 0) : 0;
    const blackIce = analyzeBlackIce(
      { ...h, temperature_2m: albedoFrost.adjustedTempC },
      prevPrecip,
      cumulativeDepthCm
    );

    rows[i] = {
      time: h.time,
      phase: phaseInfo.phase,
      wetBulbC: phaseInfo.wetBulbC,
      fzAboveGroundM: phaseInfo.fzAboveGroundM,
      snowFraction: phaseInfo.snowFraction,
      bourgouinPA: phaseInfo.bourgouinPA,
      bourgouinNA: phaseInfo.bourgouinNA,
      roebberDensityKgM3: roebber.densityKgM3,
      slr,
      crystalMorphology,
      precipMm: Number(precipMm.toFixed(2)),
      newSnowCm,
      meltCm: Number(Math.min(cumulativeDepthCm + newSnowCm, totalMeltCm).toFixed(2)),
      netSnowDepthCm: Number(cumulativeDepthCm.toFixed(1)),
      albedoFrost,
      blackIce
    };
  }

  return { rows, totalNewSnowCm: Number(totalNewSnowCm.toFixed(1)) };
}

/**
 * Analyzes the upcoming 48-hour precipitation window, intensity peak, min/expected/max snow,
 * black ice timing, and %0-100 Transport Disruption / Snow-Holiday Risk Score.
 */
export function summarizeForecastWindow(simRows, hourlyEnsemble, nowIndex, horizonHours = 48) {
  const endIdx = Math.min(simRows.length, nowIndex + horizonHours);
  const slice = simRows.slice(nowIndex, endIdx);

  const fmtTime = (iso) => (iso ? iso.slice(11, 16) : '--:--');
  const fmtDayTime = (iso) => {
    if (!iso) return '--';
    const d = new Date(iso);
    const days = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
    return `${days[d.getDay()]} ${iso.slice(11, 16)}`;
  };

  // Find longest/first meaningful precip event
  const activeIndices = [];
  slice.forEach((r, idx) => {
    if (r.precipMm >= 0.15) activeIndices.push(idx);
  });

  let windowText = 'Önümüzdeki 48 saatte belirgin yağış beklenmiyor.';
  let peakIntervalText = 'Yok';
  let peakRateMm = 0;

  if (activeIndices.length > 0) {
    const startIdx = activeIndices[0];
    let contiguousEnd = startIdx;
    for (let k = startIdx + 1; k < slice.length; k++) {
      if (slice[k].precipMm >= 0.1 || (k + 1 < slice.length && slice[k + 1].precipMm >= 0.2)) {
        contiguousEnd = k;
      } else {
        break;
      }
    }
    const duration = Math.max(1, contiguousEnd - startIdx + 1);
    windowText = `${fmtDayTime(slice[startIdx].time)} civarı başlar, ~${duration} saat sürer, ${fmtDayTime(slice[contiguousEnd].time)} itibarıyla zayıflar.`;

    // Peak 3-hour intensity
    let bestSum = -1;
    let bestStart = startIdx;
    for (let k = 0; k < slice.length - 2; k++) {
      const s = slice[k].precipMm + slice[k + 1].precipMm + slice[k + 2].precipMm;
      if (s > bestSum) {
        bestSum = s;
        bestStart = k;
      }
    }
    peakRateMm = Number((bestSum / 3).toFixed(1));
    peakIntervalText = `${fmtDayTime(slice[bestStart].time)} – ${fmtTime(slice[Math.min(slice.length - 1, bestStart + 3)].time)} (Ort. ${peakRateMm} mm/sa)`;
  }

  // Snow accumulation range (Min - Expected - Max) factoring model spread
  const expectedSnowCm = Number(slice.reduce((acc, r) => acc + r.newSnowCm, 0).toFixed(1));
  const spreadList = hourlyEnsemble.precipSpread?.slice(nowIndex, endIdx) || [];
  const avgSpreadRatio = spreadList.length > 0
    ? clamp(spreadList.reduce((a, b) => a + b, 0) / spreadList.length / 2.5, 0.18, 0.45)
    : 0.25;

  const minSnowCm = Number(Math.max(0, expectedSnowCm * (1 - avgSpreadRatio)).toFixed(1));
  const maxSnowCm = Number((expectedSnowCm * (1 + avgSpreadRatio * 1.25)).toFixed(1));
  const peakNetDepthCm = slice.reduce((mx, r) => Math.max(mx, r.netSnowDepthCm), 0);

  // Black ice peak hour
  let blackIcePeak = null;
  slice.forEach((r) => {
    if (r.blackIce.riskScore >= 40 && (!blackIcePeak || r.blackIce.riskScore > blackIcePeak.riskScore)) {
      blackIcePeak = { time: r.time, label: fmtDayTime(r.time), ...r.blackIce };
    }
  });

  // Albedo frost event
  const hardestFrost = slice.reduce((best, r) => {
    if (r.albedoFrost.active && (!best || r.albedoFrost.coolingDeltaC < best.coolingDeltaC)) {
      return { time: r.time, label: fmtDayTime(r.time), ...r.albedoFrost };
    }
    return best;
  }, null);

  // Max hourly snow rate & wind gusts for blizzard / transport risk + dominant crystal
  let maxHourlySnowCm = 0;
  let maxGustKmh = 0;
  let freezingRainHours = 0;
  let dominantCrystal = slice[0]?.crystalMorphology || null;
  let bestSnowForCrystal = -1;
  slice.forEach((r, idx) => {
    maxHourlySnowCm = Math.max(maxHourlySnowCm, r.newSnowCm);
    if (r.newSnowCm > bestSnowForCrystal && r.crystalMorphology) {
      bestSnowForCrystal = r.newSnowCm;
      dominantCrystal = r.crystalMorphology;
    }
    const g = safeNum(hourlyEnsemble.wind_gusts_10m[nowIndex + idx], 15);
    maxGustKmh = Math.max(maxGustKmh, g);
    if (r.phase === PRECIP_PHASES.FREEZING_RAIN) freezingRainHours++;
  });

  // Transport Disruption & Snow Holiday Risk Index (0 - 100%)
  const snowDepthScore = clamp((peakNetDepthCm / 25) * 45, 0, 48);
  const snowRateScore = clamp((maxHourlySnowCm / 3.5) * 22, 0, 24);
  const blizzardWindScore = peakNetDepthCm > 2 || expectedSnowCm > 2
    ? clamp(((maxGustKmh - 28) / 40) * 18, 0, 18)
    : clamp(((maxGustKmh - 55) / 40) * 14, 0, 14);
  const blackIceScore = blackIcePeak ? clamp((blackIcePeak.riskScore / 100) * 16, 0, 16) : 0;
  const fzRainScore = clamp(freezingRainHours * 10, 0, 25);

  const transportRiskPct = Math.round(clamp(
    snowDepthScore + snowRateScore + blizzardWindScore + blackIceScore + fzRainScore,
    0,
    100
  ));

  let transportLabel = 'Normal Seyir';
  if (transportRiskPct >= 75) transportLabel = 'Kritik Aksama & Yüksek Kar Tatili Olasılığı';
  else if (transportRiskPct >= 50) transportLabel = 'Yüksek Ulaşım Riski (Zincir / Kış Lastiği Zorunlu)';
  else if (transportRiskPct >= 25) transportLabel = 'Orta Risk (Geçitlerde Dikkat)';

  return {
    windowText,
    peakIntervalText,
    peakRateMm,
    expectedSnowCm,
    minSnowCm,
    maxSnowCm,
    peakNetDepthCm: Number(peakNetDepthCm.toFixed(1)),
    blackIcePeak,
    hardestFrost,
    maxGustKmh: Math.round(maxGustKmh),
    dominantCrystal,
    transportRiskPct,
    transportLabel
  };
}

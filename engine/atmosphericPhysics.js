/**
 * @file engine/atmosphericPhysics.js
 * Industry-standard thermodynamic, vertical sounding, LCL cloud base,
 * barometric front, wind shear, black ice, celestial dome, and sector analytics.
 * All formulas include strict division-by-zero and range clamping protections.
 */

import { clamp, safeDiv, safeNum } from '../services/weatherService.js';

/**
 * Stull (2011) empirical Wet-Bulb Temperature (deg C)
 * Valid across RH 5%..99%, T -20C..50C.
 */
export function computeWetBulb(tempC, rhPct) {
  const T = clamp(safeNum(tempC, 0), -60, 55);
  const RH = clamp(safeNum(rhPct, 50), 1, 100);
  const tw =
    T * Math.atan(0.151977 * Math.sqrt(RH + 8.313659)) +
    Math.atan(T + RH) -
    Math.atan(RH - 1.676331) +
    0.00391838 * Math.pow(RH, 1.5) * Math.atan(0.023101 * RH) -
    4.686035;
  return Number(clamp(tw, -65, T + 0.5).toFixed(2));
}

/**
 * Magnus-Tetens Dew Point (deg C)
 */
export function computeDewPoint(tempC, rhPct) {
  const T = clamp(safeNum(tempC, 0), -60, 55);
  const RH = clamp(safeNum(rhPct, 50), 1, 100);
  const a = 17.625;
  const b = 243.04;
  const gamma = Math.log(RH / 100) + (a * T) / (b + T);
  const td = (b * gamma) / (a - gamma);
  return Number(clamp(td, -70, T).toFixed(2));
}

/**
 * Lifting Condensation Level (LCL) Cloud Base Height in meters AGL.
 * Espy equation: Z_LCL ≈ 125 * (T - Td)
 */
export function computeLCLHeight(tempC, dewPointC) {
  const spread = Math.max(0, safeNum(tempC, 0) - safeNum(dewPointC, 0));
  return Math.round(clamp(spread * 125, 30, 8000));
}

/**
 * Mean Sea Level Pressure approximation from surface pressure and elevation.
 */
export function surfaceToMSLP(surfacePressureHpa, elevationM, tempC = 15) {
  const p = clamp(safeNum(surfacePressureHpa, 1013), 500, 1080);
  const h = clamp(safeNum(elevationM, 0), -100, 6000);
  const T_k = clamp(safeNum(tempC, 15) + 273.15, 200, 330);
  const denom = Math.max(150, T_k + 0.0065 * h);
  const mslp = p * Math.pow(1 - (0.0065 * h) / denom, -5.257);
  return Number(clamp(mslp, 920, 1065).toFixed(1));
}

/**
 * Dynamic 1000-850 hPa Environmental Lapse Rate (°C/km)
 */
export function computeDynamicLapseRate(hourData) {
  const t1000 = safeNum(hourData.temperature_1000hPa, safeNum(hourData.temperature_2m, 8) + 0.8);
  const t850 = safeNum(hourData.temperature_850hPa, t1000 - 8.8);
  const z1000 = safeNum(hourData.geopotential_height_1000hPa, 115);
  const z850 = safeNum(hourData.geopotential_height_850hPa, 1450);
  const dzKm = Math.max(0.4, (z850 - z1000) / 1000);
  const rawLapse = clamp(safeDiv(t1000 - t850, dzKm, 6.5), -8.0, 11.0);
  const effectiveLapse = clamp(rawLapse, 2.2, 9.8);
  return {
    rawLapseCPerKm: Number(rawLapse.toFixed(2)),
    effectiveLapseCPerKm: Number(effectiveLapse.toFixed(2)),
    isInversionLayer: rawLapse < 0
  };
}

/**
 * 0-6 km Vector Bulk Wind Shear & CAPE/CIN Convective Severity Analyzer
 */
export function computeBulkWindShearAndConvection(hourData) {
  const w10 = clamp(safeNum(hourData.wind_speed_10m, 10), 0, 150);
  const w850 = clamp(safeNum(hourData.wind_speed_850hPa, w10 * 1.8), 0, 220);
  const w500 = clamp(safeNum(hourData.wind_speed_500hPa, w10 * 2.8), 0, 320);

  const d10 = safeNum(hourData.wind_direction_10m, 220);
  const d850 = safeNum(hourData.wind_direction_850hPa, (d10 + 22) % 360);
  const d500 = safeNum(hourData.wind_direction_500hPa, (d10 + 42) % 360);

  const toRad = (deg) => (deg * Math.PI) / 180;
  const u10 = -w10 * Math.sin(toRad(d10));
  const v10 = -w10 * Math.cos(toRad(d10));
  const u850 = -w850 * Math.sin(toRad(d850));
  const v850 = -w850 * Math.cos(toRad(d850));
  const u500 = -w500 * Math.sin(toRad(d500));
  const v500 = -w500 * Math.cos(toRad(d500));

  const shear0_15kmKmh = Number(Math.hypot(u850 - u10, v850 - v10).toFixed(1));
  const bulkShear0_6kmKmh = Number(Math.hypot(u500 - u10, v500 - v10).toFixed(1));
  const bulkShear0_6kmMs = Number((bulkShear0_6kmKmh / 3.6).toFixed(1));

  const cape = clamp(safeNum(hourData.cape, 0), 0, 6000);
  const cin = clamp(safeNum(hourData.convective_inhibition, -35), -800, 100);
  const cinBarrier = Math.abs(Math.min(0, cin));

  // Combined convective severity score (0-100)
  const cinDamp = cinBarrier > 120 ? 0.35 : cinBarrier > 60 ? 0.72 : 1.0;
  const severityScore = Math.round(
    clamp(((cape / 22) + (bulkShear0_6kmKmh * 0.45)) * cinDamp, 0, 100)
  );

  let riskLabel = 'Düşük (Konveksiyon Zayıf)';
  if (cape >= 1000 && bulkShear0_6kmKmh >= 55 && cinBarrier <= 85) {
    riskLabel = 'Kritik (Süper Hücre / Şiddetli Oraj & Dolu)';
  } else if (cape >= 500 && bulkShear0_6kmKmh >= 40 && cinBarrier <= 110) {
    riskLabel = 'Yüksek (Çok Hücreli Fırtına / Hamle Riski)';
  } else if (cape >= 200 || (bulkShear0_6kmKmh >= 65 && cape >= 80)) {
    riskLabel = 'Orta (Konvektif Sağanak & Rüzgar Kesmesi)';
  }

  return {
    shear0_15kmKmh,
    bulkShear0_6kmKmh,
    bulkShear0_6kmMs,
    cape: Math.round(cape),
    cin: Math.round(cin),
    severityScore,
    riskLabel
  };
}

/**
 * Vertical Sounding & Inversion / Warm-Nose / Stability / Skew-T Parcel Analyzer
 */
export function analyzeVerticalSounding(hourData, elevationM = 0) {
  const t2m = safeNum(hourData.temperature_2m, 5);
  const rh2m = clamp(safeNum(hourData.relative_humidity_2m, 65), 1, 100);
  const td2m = safeNum(hourData.dew_point_2m, computeDewPoint(t2m, rh2m));
  const surfP = clamp(safeNum(hourData.surface_pressure, 1013), 450, 1060);
  const t925 = safeNum(hourData.temperature_925hPa, t2m - 3);
  const t850 = safeNum(hourData.temperature_850hPa, t2m - 5);
  const t700 = safeNum(hourData.temperature_700hPa, t850 - 9);
  const t500 = safeNum(hourData.temperature_500hPa, t700 - 16);
  const z850 = safeNum(hourData.geopotential_height_850hPa, 1450);
  const z500 = safeNum(hourData.geopotential_height_500hPa, 5500);
  const z700 = safeNum(hourData.geopotential_height_700hPa, Math.round((z850 + z500) * 0.44));
  const rh925 = clamp(safeNum(hourData.relative_humidity_925hPa, rh2m * 0.95), 5, 100);
  const rh850 = clamp(safeNum(hourData.relative_humidity_850hPa, 65), 5, 100);
  const rh700 = clamp(safeNum(hourData.relative_humidity_700hPa, rh850 * 0.82), 10, 100);
  const rh500 = clamp(rh850 * 0.55, 5, 95);
  const cape = clamp(safeNum(hourData.cape, 0), 0, 6000);
  const lapseInfo = computeDynamicLapseRate(hourData);
  const convective = computeBulkWindShearAndConvection(hourData);

  const dz_850_500_km = Math.max(1.5, (z500 - z850) / 1000);
  const lapseRate_850_500 = Number(safeDiv(t850 - t500, dz_850_500_km, 6.5).toFixed(2));

  // Surface inversion: 850 hPa warmer than surface (when surface is below 850 hPa level)
  const surfaceInversion = elevationM < z850 - 100 && t850 > t2m + 0.4;
  const inversionStrength = surfaceInversion ? Number((t850 - t2m).toFixed(1)) : 0;

  // Warm nose aloft over sub-zero surface => classic freezing rain profile
  const warmNoseAloft = t2m <= 0.5 && (t850 > 0.4 || t700 > 0.2);

  // Mid-level instability
  const unstableMid = lapseRate_850_500 >= 7.0;
  let stabilityLabel = 'Kararlı Atmosfer';
  let stabilityColor = '#38bdf8';
  if (surfaceInversion) {
    stabilityLabel = 'Sıcaklık Terselmesi (İnversiyon / Sis & Kirlilik Hapsi)';
    stabilityColor = '#f59e0b';
  } else if (warmNoseAloft) {
    stabilityLabel = 'Üst Katman Sıcak Kama (Donan Yağmur Profili)';
    stabilityColor = '#ef4444';
  } else if (cape >= 800 || lapseRate_850_500 >= 7.5) {
    stabilityLabel = 'Güçlü Konvektif Kararsızlık (Oraj / Dolu Riski)';
    stabilityColor = '#f43f5e';
  } else if (cape >= 250 || unstableMid) {
    stabilityLabel = 'Orta Derece Kararsızlık';
    stabilityColor = '#eab308';
  }

  // Estimate 0C isotherm if missing
  const freezingLevel = safeNum(
    hourData.freezing_level_height,
    t2m <= 0 ? elevationM : elevationM + t2m * 154
  );

  // Wind shear calculations
  const w10 = safeNum(hourData.wind_speed_10m, 10);
  const w80 = safeNum(hourData.wind_speed_80m, w10 * 1.25);
  const w120 = safeNum(hourData.wind_speed_120m, w10 * 1.38);
  const w925 = safeNum(hourData.wind_speed_925hPa, w10 * 1.48);
  const w850 = safeNum(hourData.wind_speed_850hPa, w10 * 1.8);
  const w500 = safeNum(hourData.wind_speed_500hPa, w10 * 2.8);
  const w700 = (w850 + w500) * 0.5;
  const windDir = safeNum(hourData.wind_direction_10m, 220);

  const lowLevelShear = Number(Math.abs(w120 - w10).toFixed(1));
  const deepLayerShear = convective.bulkShear0_6kmKmh;

  // Dew point & LCL for Skew-T Log-P
  const td925 = computeDewPoint(t925, rh925);
  const td850 = computeDewPoint(t850, rh850);
  const td700 = computeDewPoint(t700, rh700);
  const td500 = computeDewPoint(t500, rh500);
  const lclMeters = computeLCLHeight(t2m, td2m);
  const lclPressureHpa = Math.round(clamp(surfP * Math.exp(-lclMeters / 8200), 400, surfP));
  const lclTempC = Number((t2m - 0.0098 * lclMeters).toFixed(1));

  // Parcel ascent curve across pressure levels for CAPE positive area shading
  const pLevels = [Math.round(surfP), 925, 850, 775, 700, 600, 500].filter((p, i, arr) => p <= Math.round(surfP) && (i === 0 || p < arr[i - 1]));
  if (pLevels[0] > 940 && !pLevels.includes(925)) pLevels.splice(1, 0, 925);

  const interpAtP = (p) => {
    const anchors = [
      { p: surfP, t: t2m, td: td2m, rh: rh2m, w: w10, z: elevationM },
      { p: 925, t: t925, td: td925, rh: rh925, w: w925, z: safeNum(hourData.geopotential_height_925hPa, 765) },
      { p: 850, t: t850, td: td850, rh: rh850, w: w850, z: z850 },
      { p: 700, t: t700, td: td700, rh: rh700, w: w700, z: z700 },
      { p: 500, t: t500, td: td500, rh: rh500, w: w500, z: z500 }
    ].filter((a, i) => i === 0 || a.p < surfP - 10).sort((a, b) => b.p - a.p);

    if (p >= anchors[0].p) return anchors[0];
    if (p <= anchors[anchors.length - 1].p) return anchors[anchors.length - 1];
    for (let k = 0; k < anchors.length - 1; k++) {
      const hi = anchors[k];
      const lo = anchors[k + 1];
      if (p <= hi.p && p >= lo.p) {
        const f = clamp(safeDiv(Math.log(hi.p / p), Math.log(hi.p / lo.p), 0.5), 0, 1);
        return {
          p,
          t: Number((hi.t + (lo.t - hi.t) * f).toFixed(1)),
          td: Number((hi.td + (lo.td - hi.td) * f).toFixed(1)),
          rh: Math.round(hi.rh + (lo.rh - hi.rh) * f),
          w: Number((hi.w + (lo.w - hi.w) * f).toFixed(1)),
          z: Math.round(hi.z + (lo.z - hi.z) * f)
        };
      }
    }
    return anchors[0];
  };

  const thetaSfcK = (t2m + 273.15) * Math.pow(safeDiv(1000, surfP, 1), 0.286);
  const parcelBoost = cape >= 150 ? clamp(cape / 450, 0, 3.8) : 0;
  const skewTProfile = pLevels.map((p) => {
    const env = interpAtP(p);
    let parcelT;
    if (p >= lclPressureHpa) {
      parcelT = thetaSfcK * Math.pow(p / 1000, 0.286) - 273.15;
    } else {
      const dzAboveLclKm = Math.max(0, 8.2 * Math.log(safeDiv(lclPressureHpa, p, 1)));
      const moistLapse = clamp(5.8 - clamp((lclTempC + 10) / 30, 0, 1) * 1.4, 4.2, 6.2);
      parcelT = lclTempC - moistLapse * dzAboveLclKm + parcelBoost * clamp(dzAboveLclKm / 2.2, 0, 1);
    }
    return {
      pressureHpa: p,
      altitudeM: env.z,
      tempC: env.t,
      dewPointC: env.td,
      rh: env.rh,
      windKmh: env.w,
      parcelTempC: Number(clamp(parcelT, -65, 45).toFixed(1))
    };
  });

  return {
    layers: [
      { level: 'Yüzey (2m)', pressure: 'SFC', pressureNum: Math.round(surfP), altitudeM: Math.round(elevationM), tempC: Number(t2m.toFixed(1)), dewPointC: Number(td2m.toFixed(1)), rh: Math.round(rh2m), windKmh: Number(w10.toFixed(1)), windDirDeg: Math.round(windDir) },
      { level: '120m (Drone)', pressure: 'BL', pressureNum: Math.round(Math.max(400, surfP - 14)), altitudeM: Math.round(elevationM + 120), tempC: Number((t2m - 0.8).toFixed(1)), dewPointC: Number(Math.min(t2m - 0.8, td2m - 0.3).toFixed(1)), rh: Math.round(rh2m), windKmh: Number(w120.toFixed(1)), windDirDeg: Math.round((windDir + 8) % 360) },
      { level: '850 hPa', pressure: '850 hPa', pressureNum: 850, altitudeM: Math.round(z850), tempC: Number(t850.toFixed(1)), dewPointC: Number(td850.toFixed(1)), rh: Math.round(rh850), windKmh: Number(w850.toFixed(1)), windDirDeg: Math.round((windDir + 22) % 360) },
      { level: '700 hPa', pressure: '700 hPa', pressureNum: 700, altitudeM: z700, tempC: Number(t700.toFixed(1)), dewPointC: Number(td700.toFixed(1)), rh: Math.round(rh700), windKmh: Number(w700.toFixed(1)), windDirDeg: Math.round((windDir + 35) % 360) },
      { level: '500 hPa', pressure: '500 hPa', pressureNum: 500, altitudeM: Math.round(z500), tempC: Number(t500.toFixed(1)), dewPointC: Number(td500.toFixed(1)), rh: Math.round(rh500), windKmh: Number(w500.toFixed(1)), windDirDeg: Math.round((windDir + 45) % 360) }
    ],
    skewTProfile,
    surfacePressureHpa: Math.round(surfP),
    lclMeters,
    lclPressureHpa,
    lclTempC,
    lapseRate_850_500,
    dynamicLapse1000_850: lapseInfo.rawLapseCPerKm,
    effectiveLapseCPerKm: lapseInfo.effectiveLapseCPerKm,
    convective,
    surfaceInversion,
    inversionStrength,
    warmNoseAloft,
    freezingLevelM: Math.round(clamp(freezingLevel, 0, 5500)),
    cape,
    lowLevelShear,
    deepLayerShear,
    stabilityLabel,
    stabilityColor
  };
}

/**
 * Valley Cold-Air Pooling (Vadi Soğuk Hava Göllenmesi) on clear & calm nights
 * Triggers when cloud_cover < 30% and wind_speed_10m < 10 km/h during nocturnal hours.
 */
export function computeValleyColdPooling(hourData, elevationM = 0) {
  const cloud = clamp(safeNum(hourData.cloud_cover, 50), 0, 100);
  const wind = clamp(safeNum(hourData.wind_speed_10m, 12), 0, 120);
  const swRad = clamp(safeNum(hourData.shortwave_radiation, 0), 0, 1200);
  const isNight = swRad < 25;

  if (!isNight || cloud >= 30 || wind >= 10) {
    return {
      active: false,
      coolingDeltaC: 0,
      basinRisk: 'Pasif',
      conditionNote: isNight ? 'Bulutluluk/Rüzgar göllenmeyi dağıtıyor' : 'Gündüz güneşlenmesi aktif'
    };
  }

  const clearFactor = clamp((30 - cloud) / 30, 0, 1);
  const calmFactor = clamp((10 - wind) / 10, 0, 1);
  const topoFactor = clamp(0.65 + (safeNum(elevationM, 0) / 1800) * 0.55, 0.65, 1.35);
  const coolingDeltaC = Number((-2.4 * clearFactor * calmFactor * topoFactor).toFixed(2));

  return {
    active: coolingDeltaC <= -0.25,
    coolingDeltaC,
    basinRisk: coolingDeltaC <= -1.6 ? 'Yüksek Çanak Soğuması' : coolingDeltaC <= -0.8 ? 'Orta Göllenme' : 'Hafif Göllenme',
    conditionNote: `Açık (%${Math.round(cloud)}) & sakin (${wind.toFixed(1)} km/sa) gece → ${coolingDeltaC.toFixed(1)}°C soğuk hava göllenmesi`
  };
}

/**
 * Barometric Front Tendency over 3 hours
 */
export function analyzeBarometricFront(pressures, idx) {
  const cur = safeNum(pressures[idx], 1013);
  const prevIdx = Math.max(0, idx - 3);
  const prev = safeNum(pressures[prevIdx], cur);
  const delta3h = Number((cur - prev).toFixed(1));

  let status = 'Dengeli Basınç Rejimi';
  let severity = 'low';
  if (delta3h <= -3.5) {
    status = 'Hızlı Siklonik Düşüş (Sert Cephe / Fırtına Yaklaşıyor)';
    severity = 'high';
  } else if (delta3h <= -1.5) {
    status = 'Basınç Düşüşü (Alçak Basınç Cephesi)';
    severity = 'medium';
  } else if (delta3h >= 3.0) {
    status = 'Hızlı Basınç Yükselişi (Cephe Arkası Soğuk & Ayaz Riski)';
    severity = 'medium';
  } else if (delta3h >= 1.2) {
    status = 'Yüksek Basınç Sırtı Oluşumu (Açılma)';
    severity = 'low';
  }
  return { pressure: cur, delta3h, status, severity };
}

/**
 * Black Ice (Gizli Buzlanma) road-surface physics
 * Accounts for radiative night cooling of asphalt below 2m air temp.
 */
export function analyzeBlackIce(hourData, prevPrecipMm = 0, snowDepthCm = 0) {
  const t2m = safeNum(hourData.temperature_2m, 5);
  const rh = clamp(safeNum(hourData.relative_humidity_2m, 60), 0, 100);
  const cloud = clamp(safeNum(hourData.cloud_cover, 50), 0, 100);
  const swRad = clamp(safeNum(hourData.shortwave_radiation, 0), 0, 1200);
  const wind = clamp(safeNum(hourData.wind_speed_10m, 10), 0, 120);
  const precip = clamp(safeNum(hourData.precipitation, 0), 0, 100);

  // Nighttime radiative cooling lowers road asphalt 1.2 - 2.6°C below 2m air when clear & calm
  const isNight = swRad < 20;
  const clearFactor = 1 - cloud / 100;
  const calmFactor = clamp(1 - wind / 30, 0.2, 1);
  const radDrop = isNight ? 2.4 * clearFactor * calmFactor : -swRad * 0.008;
  const roadSurfaceTemp = Number((t2m - radDrop).toFixed(1));

  const moisturePresent = precip > 0.05 || prevPrecipMm > 0.2 || snowDepthCm > 0.3 || rh >= 84;
  let riskScore = 0;
  if (roadSurfaceTemp <= 0.5 && moisturePresent) {
    riskScore = clamp(55 + (0.5 - roadSurfaceTemp) * 14 + (rh - 70) * 0.5, 0, 100);
  } else if (roadSurfaceTemp <= 2.0 && moisturePresent) {
    riskScore = clamp((2.0 - roadSurfaceTemp) * 24 + (precip > 0 ? 15 : 0), 0, 60);
  }

  let level = 'Düşük';
  if (riskScore >= 70) level = 'Kritik (Gizli Buzlanma)';
  else if (riskScore >= 40) level = 'Yüksek';
  else if (riskScore >= 18) level = 'Orta';

  return {
    roadSurfaceTemp,
    riskScore: Math.round(riskScore),
    level,
    moisturePresent
  };
}

/**
 * Celestial Dome: Sun & Moon Azimuth/Elevation, Golden Hour, Blue Hour, Twilight, Moon Phase
 */
export function computeCelestialState(isoTimeStr, lat, lon) {
  const d = isoTimeStr ? new Date(isoTimeStr) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;

  const startOfYear = new Date(validDate.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((validDate - startOfYear) / 86400000);
  const localHour = validDate.getHours() + validDate.getMinutes() / 60;

  const latRad = (clamp(lat, -89.9, 89.9) * Math.PI) / 180;
  // Solar declination (rad)
  const decl = (23.44 * Math.PI / 180) * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81));

  // Hour angle: 15 deg per hour from solar noon (~12:00)
  const hourAngle = ((localHour - 12) * 15 * Math.PI) / 180;
  const sinAlt = clamp(
    Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(hourAngle),
    -1,
    1
  );
  const sunAltDeg = Number(((Math.asin(sinAlt) * 180) / Math.PI).toFixed(1));

  const cosAz = clamp(
    safeDiv(Math.sin(decl) - Math.sin(latRad) * sinAlt, Math.cos(latRad) * Math.cos(Math.asin(sinAlt)), 0),
    -1,
    1
  );
  let sunAzDeg = (Math.acos(cosAz) * 180) / Math.PI;
  if (hourAngle > 0) sunAzDeg = 360 - sunAzDeg;
  sunAzDeg = Number(sunAzDeg.toFixed(1));

  // Sunrise / Sunset calculation
  const cosH0 = clamp(-Math.tan(latRad) * Math.tan(decl), -0.999, 0.999);
  const halfDayHours = ((Math.acos(cosH0) * 180) / Math.PI) / 15;
  const sunriseHour = clamp(12 - halfDayHours, 0, 12);
  const sunsetHour = clamp(12 + halfDayHours, 12, 24);

  const fmtHour = (h) => {
    const wrapped = ((h % 24) + 24) % 24;
    const hh = Math.floor(wrapped);
    const mm = Math.floor((wrapped - hh) * 60);
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };

  // Moon phase using synodic month (29.53058867 days) from reference new moon 2000-01-06 18:14 UTC
  const refNewMoon = Date.UTC(2000, 0, 6, 18, 14, 0);
  const daysSince = (validDate.getTime() - refNewMoon) / 86400000;
  const synodic = 29.53058867;
  const phaseFrac = (((daysSince % synodic) + synodic) % synodic) / synodic; // 0=new, 0.5=full
  const moonIllumPct = Math.round(((1 - Math.cos(phaseFrac * 2 * Math.PI)) / 2) * 100);

  let moonPhaseName = 'Yeni Ay';
  if (phaseFrac > 0.05 && phaseFrac < 0.22) moonPhaseName = 'Hilal (Büyüyen)';
  else if (phaseFrac >= 0.22 && phaseFrac < 0.28) moonPhaseName = 'İlk Dördün';
  else if (phaseFrac >= 0.28 && phaseFrac < 0.46) moonPhaseName = 'Şişkin Ay (Büyüyen)';
  else if (phaseFrac >= 0.46 && phaseFrac <= 0.54) moonPhaseName = 'Dolunay';
  else if (phaseFrac > 0.54 && phaseFrac < 0.72) moonPhaseName = 'Şişkin Ay (Küçülen)';
  else if (phaseFrac >= 0.72 && phaseFrac < 0.78) moonPhaseName = 'Son Dördün';
  else if (phaseFrac >= 0.78 && phaseFrac < 0.95) moonPhaseName = 'Hilal (Küçülen)';

  // Approximate Moon altitude offset by phase angle relative to sun
  const moonHourAngle = hourAngle - phaseFrac * 2 * Math.PI;
  const sinMoonAlt = clamp(
    Math.sin(latRad) * Math.sin(-decl * 0.7) + Math.cos(latRad) * Math.cos(-decl * 0.7) * Math.cos(moonHourAngle),
    -1,
    1
  );
  const moonAltDeg = Number(((Math.asin(sinMoonAlt) * 180) / Math.PI).toFixed(1));

  // Light window status
  let lightWindow = 'Gece';
  if (sunAltDeg > 6) lightWindow = 'Gündüz (Tam Güneş)';
  else if (sunAltDeg >= -0.8) lightWindow = 'Altın Saat (Golden Hour)';
  else if (sunAltDeg >= -6) lightWindow = 'Mavi Saat (Sivil Alacakaranlık)';
  else if (sunAltDeg >= -12) lightWindow = 'Denizcilik Alacakaranlığı';
  else if (sunAltDeg >= -18) lightWindow = 'Astronomik Alacakaranlık';

  return {
    sunAltDeg,
    sunAzDeg,
    moonAltDeg,
    moonIllumPct,
    moonPhaseName,
    phaseFrac,
    lightWindow,
    sunrise: fmtHour(sunriseHour),
    sunset: fmtHour(sunsetHour),
    goldenMorning: `${fmtHour(sunriseHour - 0.15)} – ${fmtHour(sunriseHour + 0.85)}`,
    goldenEvening: `${fmtHour(sunsetHour - 0.85)} – ${fmtHour(sunsetHour + 0.15)}`,
    blueMorning: `${fmtHour(sunriseHour - 0.65)} – ${fmtHour(sunriseHour - 0.15)}`,
    blueEvening: `${fmtHour(sunsetHour + 0.15)} – ${fmtHour(sunsetHour + 0.65)}`,
    astroDark: `${fmtHour(sunsetHour + 1.4)} – ${fmtHour(sunriseHour - 1.4)}`
  };
}

/**
 * Computes Sector Mode telemetry cards for a given hour
 */
export function computeSectorTelemetry(hourData, sounding, celestial, elevationM = 0) {
  const t2m = safeNum(hourData.temperature_2m, 10);
  const td = safeNum(hourData.dew_point_2m, computeDewPoint(t2m, hourData.relative_humidity_2m));
  const rh = clamp(safeNum(hourData.relative_humidity_2m, 60), 0, 100);
  const w10 = safeNum(hourData.wind_speed_10m, 10);
  const w80 = safeNum(hourData.wind_speed_80m, w10 * 1.25);
  const w120 = safeNum(hourData.wind_speed_120m, w10 * 1.38);
  const gust = safeNum(hourData.wind_gusts_10m, w10 * 1.4);
  const lcl = computeLCLHeight(t2m, td);
  const visKm = Number((safeNum(hourData.visibility, 16000) / 1000).toFixed(1));
  const cloudLow = clamp(safeNum(hourData.cloud_cover_low, 20), 0, 100);
  const cloudMid = clamp(safeNum(hourData.cloud_cover_mid, 20), 0, 100);
  const cloudHigh = clamp(safeNum(hourData.cloud_cover_high, 20), 0, 100);
  const soilM = clamp(safeNum(hourData.soil_moisture_0_to_1cm, 0.22), 0, 0.6);

  // Aviation & Drone
  const turbulenceIdx = Math.round(clamp(sounding.lowLevelShear * 3.5 + (gust - w10) * 2.2 + sounding.cape * 0.03, 0, 100));
  const icingRisk = t2m <= 2 && t2m >= -15 && rh >= 75 ? 'Orta/Yüksek (0°C – -15°C Nemli Bulut)' : 'Düşük';
  let droneStatus = 'Uçuşa Uygun';
  if (gust >= 45 || w120 >= 50 || visKm < 1.5 || safeNum(hourData.precipitation, 0) > 1.5) {
    droneStatus = 'Uçuş Riskli / İptal Önerilir';
  } else if (gust >= 30 || w120 >= 35 || turbulenceIdx >= 45) {
    droneStatus = 'Dikkatli Uçuş (Rüzgar Kesmesi)';
  }

  // Astrophotography
  const clearSkyScore = Math.round(clamp(100 - Math.max(cloudLow * 0.95, cloudMid * 0.78, cloudHigh * 0.42), 0, 100));
  const jetStream500 = safeNum(hourData.wind_speed_500hPa, 45);
  const seeingScore = Math.round(clamp(100 - jetStream500 * 0.45 - sounding.lowLevelShear * 1.4, 15, 98));
  const dewMargin = Number((t2m - td).toFixed(1));
  const lensDewRisk = dewMargin <= 2.0 ? 'Yüksek (Isıtıcı Şart)' : dewMargin <= 4.5 ? 'Orta' : 'Düşük';
  const astroScore = Math.round(clamp(clearSkyScore * 0.6 + seeingScore * 0.25 + (100 - celestial.moonIllumPct) * 0.15, 0, 100));

  // Agriculture & Energy
  const hdd = Number(Math.max(0, 18 - t2m).toFixed(1));
  const cdd = Number(Math.max(0, t2m - 22).toFixed(1));
  const radFrostRisk = t2m <= 3.5 && cloudLow < 35 && w10 < 12 ? 'Yüksek (Radyasyon Donu)' : t2m <= 0 ? 'Mutlak Don' : 'Düşük';
  const soilPct = Math.round(clamp((soilM / 0.45) * 100, 0, 100));

  return {
    aviation: {
      lclMeters: lcl,
      wind80m: Number(w80.toFixed(1)),
      wind120m: Number(w120.toFixed(1)),
      windShear10_120: sounding.lowLevelShear,
      turbulenceIdx,
      icingRisk,
      visibilityKm: visKm,
      droneStatus,
      densityAltitudeM: Math.round(elevationM + (t2m - (15 - 0.0065 * elevationM)) * 36)
    },
    astro: {
      astroScore,
      clearSkyScore,
      seeingScore,
      lensDewRisk,
      dewMargin,
      moonIllumPct: celestial.moonIllumPct,
      cloudLayers: `${Math.round(cloudLow)}% / ${Math.round(cloudMid)}% / ${Math.round(cloudHigh)}%`
    },
    agri: {
      hdd,
      cdd,
      radFrostRisk,
      soilMoistureM3: Number(soilM.toFixed(3)),
      soilMoisturePct: soilPct,
      evapPotential: Number(clamp(safeNum(hourData.shortwave_radiation, 0) * 0.008 + (100 - rh) * 0.04, 0, 12).toFixed(1))
    }
  };
}

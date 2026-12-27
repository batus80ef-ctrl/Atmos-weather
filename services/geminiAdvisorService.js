/**
 * @file services/geminiAdvisorService.js
 * v2.0 Structured JSON Telemetry & Action-Oriented Gemini Advisor.
 * Feeds structured JSON (raw metrics, 6h pressure/humidity trends, wind gusts,
 * UV & Air Quality, and fusion confidence) into Gemini (optional user key)
 * with an instant deterministic zero-key synthesizer fallback.
 */

import { clamp, safeNum } from './weatherService.js';
import { computeSixHourTrends } from './weatherFusionService.js';
import { PRECIP_PHASES } from '../engine/precipitationSnowPhysics.js';

const GEMINI_KEY_STORAGE = 'atmos_gemini_api_key_v2';

export function getSavedGeminiApiKey() {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch {
    return '';
  }
}

export function setSavedGeminiApiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (!clean) {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    } else {
      localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    }
    return clean;
  } catch {
    return '';
  }
}

/**
 * Builds the structured telemetry JSON payload consumed by Gemini / local synthesizer.
 */
export function buildGeminiStructuredPayload(analysis, bundle, offset = 0) {
  const ens = analysis.ensemble;
  const idx = clamp(analysis.nowIdx + offset, 0, ens.times.length - 1);
  const sim = analysis.simRows[idx] || analysis.curSim || {};
  const trend6h = computeSixHourTrends(ens, idx);

  const end24 = Math.min(ens.times.length, analysis.nowIdx + 24);
  const temps24 = ens.temperature_2m.slice(analysis.nowIdx, end24);
  const hi24 = temps24.length ? Number(Math.max(...temps24).toFixed(1)) : safeNum(ens.temperature_2m[idx], 0);
  const lo24 = temps24.length ? Number(Math.min(...temps24).toFixed(1)) : safeNum(ens.temperature_2m[idx], 0);

  // Max precip probability & wind gust over next 6 hours
  const end6 = Math.min(ens.times.length, idx + 6);
  let maxPop6h = 0;
  let maxPrecip6h = 0;
  let maxGust6h = 0;
  for (let i = idx; i < end6; i++) {
    maxPop6h = Math.max(maxPop6h, safeNum(ens.precipProbPct?.[i], 0));
    maxPrecip6h += safeNum(ens.precipitation?.[i], 0);
    maxGust6h = Math.max(maxGust6h, safeNum(ens.wind_gusts_10m?.[i], 0));
  }

  const aqIdx = clamp(idx, 0, (bundle?.airQuality?.european_aqi?.length || 1) - 1);
  const eaqi = Math.round(safeNum(bundle?.airQuality?.european_aqi?.[aqIdx], 24));
  const pm25 = Number(safeNum(bundle?.airQuality?.pm2_5?.[aqIdx], 10).toFixed(1));
  const uv = Number(safeNum(ens.uv_index?.[idx], 0).toFixed(1));
  const wind10 = Number(safeNum(ens.wind_speed_10m?.[idx], 0).toFixed(1));
  const gust10 = Number(safeNum(ens.wind_gusts_10m?.[idx], wind10).toFixed(1));

  const fusionConf = bundle?.fusionMeta?.fusionConfidencePct ?? analysis.avgAgreement ?? 85;
  const agreePct = Math.round(safeNum(ens.agreementPct?.[idx], analysis.avgAgreement ?? 85));
  const overallConfidence = Math.round(clamp(fusionConf * 0.55 + agreePct * 0.45, 50, 99));

  return {
    location: analysis.locationName,
    timestamp: ens.times[idx],
    elevationM: Math.round(ens.targetElevation),
    rawMetrics: {
      tempC: Number(safeNum(ens.temperature_2m[idx], 0).toFixed(1)),
      apparentTempC: Number(safeNum(ens.apparent_temperature[idx], 0).toFixed(1)),
      high24hC: hi24,
      low24hC: lo24,
      humidityPct: Math.round(safeNum(ens.relative_humidity_2m[idx], 60)),
      pressureHpa: Number(safeNum(ens.surface_pressure[idx], 1013).toFixed(1)),
      cloudCoverPct: Math.round(safeNum(ens.cloud_cover[idx], 40)),
      phase: sim.phase || PRECIP_PHASES.NONE,
      precipMmHr: Number(safeNum(ens.precipitation[idx], 0).toFixed(2)),
      precipProbPct: Math.round(safeNum(ens.precipProbPct?.[idx], 0)),
      next6hMaxPopPct: Math.round(maxPop6h),
      next6hTotalPrecipMm: Number(maxPrecip6h.toFixed(1))
    },
    trend6h,
    windGusts: {
      wind10mKmh: wind10,
      gust10mKmh: gust10,
      next6hMaxGustKmh: Math.round(maxGust6h),
      gustFactor: wind10 > 1 ? Number((gust10 / wind10).toFixed(2)) : 1,
      windDirDeg: Math.round(safeNum(ens.wind_direction_10m[idx], 0))
    },
    uvAndAirQuality: {
      uvIndex: uv,
      uvCategory: uv >= 8 ? 'Çok Yüksek' : uv >= 6 ? 'Yüksek' : uv >= 3 ? 'Orta' : 'Düşük',
      eaqi,
      pm25,
      aqCategory: eaqi <= 25 ? 'İyi' : eaqi <= 50 ? 'Orta' : eaqi <= 75 ? 'Hassas' : 'Kötü'
    },
    confidence: {
      overallPct: overallConfidence,
      label: overallConfidence >= 85 ? 'Yüksek Güven' : overallConfidence >= 70 ? 'Orta Güven' : 'Değişken',
      sources: bundle?.fusionMeta?.sourcesUsed || ['Open-Meteo (ECMWF/GFS/ICON)']
    }
  };
}

/**
 * Deterministic instant action synthesizer consuming the exact structured JSON payload.
 */
export function synthesizeActionAdvice(payload) {
  const r = payload.rawMetrics;
  const t6 = payload.trend6h;
  const wg = payload.windGusts;
  const uaq = payload.uvAndAirQuality;
  const conf = payload.confidence;

  // Clothing advice
  let clothing = '';
  const app = r.apparentTempC;
  if (app <= 0) clothing = 'Kalın kışlık mont, bere ve termal katman giyin.';
  else if (app <= 8) clothing = 'Katmanlı giyinin ve rüzgar kesen ceket alın.';
  else if (app <= 16) clothing = 'İnce kazak veya mevsimlik ceket yeterli.';
  else if (app <= 24) clothing = 'Nefes alan hafif kıyafetler tercih edin.';
  else clothing = 'Açık renk, terletmeyen yazlık giyim ve şapka önerilir.';

  if (r.next6hMaxPopPct >= 45 || r.precipMmHr >= 0.3) {
    clothing += ' Su geçirmez katman/şemsiye taşıyın.';
  }

  // Outdoor / Walk advice
  let outdoorWalk = '';
  const walkScorePenalty =
    (r.next6hMaxPopPct >= 60 ? 35 : r.next6hMaxPopPct >= 35 ? 15 : 0) +
    (wg.next6hMaxGustKmh >= 50 ? 30 : wg.next6hMaxGustKmh >= 35 ? 15 : 0) +
    (uaq.eaqi >= 75 ? 25 : 0) +
    (app < -2 || app > 34 ? 20 : 0);
  const walkScore = clamp(100 - walkScorePenalty, 15, 100);

  if (walkScore >= 80) {
    outdoorWalk = `Yürüyüş ve açık hava için ideal (${walkScore}/100 • Hava Kalitesi ${uaq.aqCategory}${uaq.uvIndex >= 5 ? ', güneş gözlüğü önerilir' : ''}).`;
  } else if (walkScore >= 55) {
    outdoorWalk = `Kısa dış mekan yürüyüşü uygun (${walkScore}/100); ${wg.next6hMaxGustKmh >= 35 ? `hamle ${wg.next6hMaxGustKmh} km/sa` : `UV ${uaq.uvIndex}`}.`;
  } else {
    outdoorWalk = `Dış mekan koşulları zorlu (${walkScore}/100); kapalı alan aktivitesi tercih edin.`;
  }

  // Rain / Gust / Frost warning
  let precipAlert = '';
  if (r.phase !== PRECIP_PHASES.NONE && r.precipMmHr >= 0.2) {
    precipAlert = `Aktif ${r.phase.toLowerCase()} (${r.precipMmHr} mm/sa); 6s toplam ~${r.next6hTotalPrecipMm} mm.`;
  } else if (r.next6hMaxPopPct >= 50) {
    precipAlert = `Önümüzdeki 6 saatte %${r.next6hMaxPopPct} yağış olasılığı (${t6.pressureTrendLabel}).`;
  } else if (wg.next6hMaxGustKmh >= 45) {
    precipAlert = `Kuvvetli rüzgar hamlesi bekleniyor (maks. ${wg.next6hMaxGustKmh} km/sa).`;
  } else if (r.low24hC <= 1) {
    precipAlert = `Gece/sabah ${r.low24hC}°C ile don ve gizli buzlanma riski var.`;
  } else {
    precipAlert = `Önümüzdeki 6 saatte kritik yağış/fırtına riski düşük (%${r.next6hMaxPopPct}).`;
  }

  // Single-sentence Hero smart summary
  let oneLiner = '';
  if (r.phase !== PRECIP_PHASES.NONE && r.precipMmHr >= 0.2) {
    oneLiner = `Şu an ${r.phase.toLowerCase()} etkili (hissedilen ${r.apparentTempC}°C); dışarı çıkarken su geçirmez koruma alın.`;
  } else if (t6.pressureDelta6hHpa <= -2.0 && r.next6hMaxPopPct >= 40) {
    oneLiner = `6 saatlik basınç düşüşü (${t6.pressureDelta6hHpa} hPa) ile yağış ihtimali %${r.next6hMaxPopPct}'e yükseliyor; tedbirli çıkın.`;
  } else if (wg.gust10mKmh >= 40) {
    oneLiner = `Sert rüzgar hamleleri (${wg.gust10mKmh} km/sa) hissedilen sıcaklığı ${r.apparentTempC}°C'ye düşürüyor; rüzgarlık önerilir.`;
  } else if (r.low24hC <= 0 && r.tempC > 0) {
    oneLiner = `Gündüz ılıman (${r.tempC}°C) ancak gece ${r.low24hC}°C'ye sert düşüşle don/buzlanma riski bekleniyor.`;
  } else if (uaq.uvIndex >= 6) {
    oneLiner = `Yüksek UV (${uaq.uvIndex}) altında açık ve ${r.tempC}°C seyir; gölge ve güneş koruması önerilir.`;
  } else {
    oneLiner = `${r.tempC}°C ve %${r.humidityPct} nemle ${walkScore >= 75 ? 'dış mekan için oldukça dengeli' : 'değişken'} hava (${t6.pressureTrendLabel.toLowerCase()}).`;
  }

  return {
    source: 'gemini-structured-local',
    oneLiner,
    confidenceBadge: `Güven: %${conf.overallPct} (${conf.label})`,
    confidencePct: conf.overallPct,
    walkScore,
    actions: {
      clothing,
      outdoorWalk,
      precipAlert
    },
    payload
  };
}

/**
 * Optionally calls live Google Gemini API (gemini-2.5-flash) with the structured JSON payload
 * when the user has configured an API key, falling back cleanly to synthesizeActionAdvice().
 */
export async function generateGeminiActionSummary(analysis, bundle, offset = 0) {
  const payload = buildGeminiStructuredPayload(analysis, bundle, offset);
  const localResult = synthesizeActionAdvice(payload);

  const apiKey = getSavedGeminiApiKey();
  if (!apiKey) {
    return localResult;
  }

  const prompt = [
    'Sen operasyonel bir Türk meteoroloji uzmanısın. Aşağıdaki yapılandırılmış telemetri JSON verisini analiz et.',
    'Sadece geçerli JSON döndür: {"oneLiner":"max 18 kelime tek cümle özet","clothing":"kısa giyim önerisi","outdoorWalk":"yürüyüş/dış mekan önerisi","precipAlert":"yağış/rüzgar uyarısı"}.',
    'Rakamları ve güven düzeyini (%' + payload.confidence.overallPct + ') dikkate al, gereksiz dolgu cümle kurma.',
    JSON.stringify(payload)
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: 260,
            responseMimeType: 'application/json'
          }
        })
      }
    );
    clearTimeout(timer);
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const json = await res.json();
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) throw new Error('Empty Gemini response');
    const parsed = JSON.parse(rawText);
    if (parsed?.oneLiner) {
      return {
        ...localResult,
        source: 'gemini-live-api',
        oneLiner: String(parsed.oneLiner),
        actions: {
          clothing: String(parsed.clothing || localResult.actions.clothing),
          outdoorWalk: String(parsed.outdoorWalk || localResult.actions.outdoorWalk),
          precipAlert: String(parsed.precipAlert || localResult.actions.precipAlert)
        }
      };
    }
  } catch {
    clearTimeout(timer);
  }
  return localResult;
}

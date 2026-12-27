/**
 * @file ui/dashboard.js
 * Upgraded Dark-mode Glassmorphic UI Renderer:
 * - Crisp SVG weather icons & Hero weather icon
 * - Clickable 48h Hourly Icon Strip (syncs timeline on click)
 * - 10-Day Daily Outlook Cards with min-max thermal gradient bars
 * - 3-Layer Cloud Deck & Air Quality Visual Gauges
 * - Interactive Hover Tooltips on Canvas charts
 * - Celestial Dome + Hourly UV/Thermal Comfort Bar
 */

import { clamp, safeDiv, safeNum, MODELS } from '../services/weatherService.js';
import { surfaceToMSLP } from '../engine/atmosphericPhysics.js';
import { PRECIP_PHASES } from '../engine/precipitationSnowPhysics.js';
import { exportAndShareNativeOrWeb } from '../services/nativeBridge.js';
import { renderNeonHourlySpline, resizeAllECharts } from '../visuals/EChartsPanel.js';
import { WORLD_LAND_TOPO, WORLD_COUNTRIES_TOPO, decodeTopoArcs, extractRingFromArcIndices } from '../visuals/worldAtlasData.js';

let _miniRadarAtlasCache = null;
function getMiniRadarAtlas() {
  if (_miniRadarAtlasCache) return _miniRadarAtlasCache;
  const landArcs = decodeTopoArcs(WORLD_LAND_TOPO);
  const borderArcs = decodeTopoArcs(WORLD_COUNTRIES_TOPO);
  const landRings = [];
  for (const g of WORLD_LAND_TOPO.rings || []) {
    if (g.t === 0) {
      g.a.forEach((ra) => landRings.push(extractRingFromArcIndices(ra, landArcs)));
    } else {
      g.a.forEach((poly) => poly.forEach((ra) => landRings.push(extractRingFromArcIndices(ra, landArcs))));
    }
  }
  const borderLines = [];
  for (const g of WORLD_COUNTRIES_TOPO.geometries || []) {
    if (g.t === 0) {
      g.a.forEach((ra) => borderLines.push(extractRingFromArcIndices(ra, borderArcs)));
    } else {
      g.a.forEach((poly) => poly.forEach((ra) => borderLines.push(extractRingFromArcIndices(ra, borderArcs))));
    }
  }
  _miniRadarAtlasCache = { landRings, borderLines };
  return _miniRadarAtlasCache;
}

let _svgSeq = 0;
let _isScrubbingActive = false;
let _scrollAnchorY = typeof window !== 'undefined' ? window.scrollY : 0;

export function hideAllChartTooltips() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.chart-tooltip').forEach((el) => {
    el.style.display = 'none';
  });
}

if (typeof window !== 'undefined' && !window.__atmosTooltipGlobalBound) {
  window.__atmosTooltipGlobalBound = true;
  window.addEventListener(
    'scroll',
    () => {
      if (_isScrubbingActive) return;
      if (Math.abs(window.scrollY - _scrollAnchorY) >= 18) {
        hideAllChartTooltips();
        _scrollAnchorY = window.scrollY;
      }
    },
    { passive: true }
  );
  document.addEventListener(
    'touchstart',
    (e) => {
      if (!e.target?.closest?.('.chart-box')) {
        _isScrubbingActive = false;
        hideAllChartTooltips();
      }
    },
    { passive: true }
  );
  document.addEventListener('pointerdown', (e) => {
    if (!e.target?.closest?.('.chart-box')) {
      _isScrubbingActive = false;
      hideAllChartTooltips();
    }
  });
}

export function getHeroWeatherArtHTML(phase, cloudPct, isNight, cape) {
  let asset = 'sun.webp';
  let alt = 'Güneşli';
  if (cape >= 450 && phase !== PRECIP_PHASES.NONE) {
    asset = 'storm.webp';
    alt = 'Gök Gürültülü Fırtına';
  } else if (phase === PRECIP_PHASES.DRY_SNOW || phase === PRECIP_PHASES.WET_SNOW) {
    asset = 'snow.webp';
    alt = 'Kar Yağışı';
  } else if (
    phase === PRECIP_PHASES.RAIN ||
    phase === PRECIP_PHASES.SLEET ||
    phase === PRECIP_PHASES.FREEZING_RAIN
  ) {
    asset = 'rain.webp';
    alt = 'Yağmur';
  } else if (cloudPct >= 35) {
    asset = isNight ? 'moon.webp' : 'partly.webp';
    alt = cloudPct >= 75 ? 'Çok Bulutlu' : 'Parçalı Bulutlu';
  } else if (isNight) {
    asset = 'moon.webp';
    alt = 'Açık Gece';
  }
  const fallbackSvg = getWeatherIconSVG(phase, cloudPct, isNight, cape, 84);
  return `<img class="v3-sculpture-img" src="./assets/weather3d/${asset}" alt="${alt}" loading="eager" decoding="async" onerror="this.style.display='none'; if(this.nextElementSibling)this.nextElementSibling.style.display='block';" /><div class="v3-sculpture-fallback" style="display:none">${fallbackSvg}</div>`;
}

export function getWeatherIconSVG(phase, cloudPct, isNight, cape, size = 32) {
  const s = size;
  const uid = ++_svgSeq;
  const defs = `<defs>
    <linearGradient id="cb_${uid}" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="#cbd5e1" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#475569" stop-opacity="0.88"/>
    </linearGradient>
    <linearGradient id="cf_${uid}" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.98"/>
      <stop offset="55%" stop-color="#e2e8f0" stop-opacity="0.93"/>
      <stop offset="100%" stop-color="#94a3b8" stop-opacity="0.86"/>
    </linearGradient>
    <radialGradient id="sg_${uid}" cx="45%" cy="40%" r="55%">
      <stop offset="0%" stop-color="#fffbeb"/>
      <stop offset="38%" stop-color="#fde047"/>
      <stop offset="78%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#ea580c"/>
    </radialGradient>
    <radialGradient id="sh_${uid}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fde047" stop-opacity="0.72"/>
      <stop offset="55%" stop-color="#fbbf24" stop-opacity="0.26"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rg_${uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#e0f2fe"/>
      <stop offset="40%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>
    <radialGradient id="mn_${uid}" cx="35%" cy="30%" r="70%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="65%" stop-color="#e2e8f0"/>
      <stop offset="100%" stop-color="#94a3b8"/>
    </radialGradient>
    <filter id="gl_${uid}" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="1.6" result="b"/>
      <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>`;

  const frontCloud = `<path d="M7.2 22.8h19.2a4.9 4.9 0 0 0 1-9.7A6.8 6.8 0 0 0 14.2 10.1a5.4 5.4 0 0 0-7 12.7z" fill="url(#cf_${uid})" stroke="rgba(255,255,255,0.65)" stroke-width="0.65"/>`;
  const backCloud = `<path d="M12.2 18.2h14.6a4.1 4.1 0 0 0 .8-8.1A5.8 5.8 0 0 0 16.4 7.8a4.6 4.6 0 0 0-4.2 10.4z" fill="url(#cb_${uid})" opacity="0.8"/>`;

  if (cape >= 450 && phase !== PRECIP_PHASES.NONE) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      ${backCloud}
      ${frontCloud}
      <path d="M19.8 19.2l-4.4 7.2h3.9l-2 6.8 6.9-8.5h-4.2l2.1-5.5z" fill="#fde047" stroke="#f59e0b" stroke-width="0.5" filter="url(#gl_${uid})"/>
    </svg>`;
  }
  if (phase === PRECIP_PHASES.DRY_SNOW || phase === PRECIP_PHASES.WET_SNOW) {
    const flake = (fx, fy, fr) => `<g transform="translate(${fx},${fy})" stroke="#e0f2fe" stroke-width="1.2" stroke-linecap="round" filter="url(#gl_${uid})">
      <line x1="0" y1="-${fr}" x2="0" y2="${fr}"/>
      <line x1="-${(fr*0.86).toFixed(1)}" y1="-${(fr*0.5).toFixed(1)}" x2="${(fr*0.86).toFixed(1)}" y2="${(fr*0.5).toFixed(1)}"/>
      <line x1="-${(fr*0.86).toFixed(1)}" y1="${(fr*0.5).toFixed(1)}" x2="${(fr*0.86).toFixed(1)}" y2="-${(fr*0.5).toFixed(1)}"/>
      <circle cx="0" cy="0" r="0.95" fill="#ffffff" stroke="none"/>
    </g>`;
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      ${backCloud}
      ${frontCloud}
      ${flake(12.2, 27.6, 2.8)}${flake(23.8, 27.1, 2.8)}${flake(18, 31.4, 2.6)}
    </svg>`;
  }
  if (phase === PRECIP_PHASES.SLEET || phase === PRECIP_PHASES.FREEZING_RAIN) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      ${backCloud}
      ${frontCloud}
      <path d="M12.2 24.4c0 0-2 3.2-2 4.5a2 2 0 0 0 4 0c0-1.3-2-4.5-2-4.5z" fill="url(#rg_${uid})" filter="url(#gl_${uid})"/>
      <polygon points="18.5,24.4 20.8,26.8 18.5,29.2 16.2,26.8" fill="#e0f2fe" stroke="#7dd3fc" stroke-width="0.5" filter="url(#gl_${uid})"/>
      <path d="M24.2 24c0 0-2 3.2-2 4.5a2 2 0 0 0 4 0c0-1.3-2-4.5-2-4.5z" fill="url(#rg_${uid})" filter="url(#gl_${uid})"/>
    </svg>`;
  }
  if (phase === PRECIP_PHASES.RAIN) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      ${backCloud}
      ${frontCloud}
      <path d="M12.2 24.2c0 0-1.9 3.1-1.9 4.3a1.9 1.9 0 0 0 3.8 0c0-1.2-1.9-4.3-1.9-4.3z" fill="url(#rg_${uid})" filter="url(#gl_${uid})"/>
      <path d="M18 25.6c0 0-1.9 3.1-1.9 4.3a1.9 1.9 0 0 0 3.8 0c0-1.2-1.9-4.3-1.9-4.3z" fill="url(#rg_${uid})" filter="url(#gl_${uid})"/>
      <path d="M23.8 24.2c0 0-1.9 3.1-1.9 4.3a1.9 1.9 0 0 0 3.8 0c0-1.2-1.9-4.3-1.9-4.3z" fill="url(#rg_${uid})" filter="url(#gl_${uid})"/>
    </svg>`;
  }
  if (cloudPct >= 75) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      <path d="M11 20.5h16.2a4.6 4.6 0 0 0 .9-9.1A6.4 6.4 0 0 0 16 9a5.2 5.2 0 0 0-5 11.5z" fill="url(#cb_${uid})" opacity="0.88"/>
      <path d="M6.4 26.2h20.4a5.3 5.3 0 0 0 .9-10.5A7.2 7.2 0 0 0 14 12.6a5.8 5.8 0 0 0-7.6 13.6z" fill="url(#cf_${uid})" stroke="rgba(255,255,255,0.65)" stroke-width="0.65"/>
    </svg>`;
  }
  if (cloudPct >= 30) {
    if (isNight) {
      return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
        <circle cx="24" cy="12" r="9" fill="#7dd3fc" opacity="0.16"/>
        <path d="M23.5 6.8a6.6 6.6 0 1 0 5.8 9.6A5.5 5.5 0 0 1 23.5 6.8z" fill="url(#mn_${uid})" filter="url(#gl_${uid})"/>
        <circle cx="28.6" cy="8.2" r="1" fill="#fef08a"/>
        <path d="M7.2 26h18a4.8 4.8 0 0 0 .8-9.5A6.5 6.5 0 0 0 13.6 14a5.2 5.2 0 0 0-6.4 12z" fill="url(#cf_${uid})" stroke="rgba(255,255,255,0.65)" stroke-width="0.65"/>
      </svg>`;
    }
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      <circle cx="23.6" cy="12.2" r="10.2" fill="url(#sh_${uid})"/>
      <circle cx="23.6" cy="12.2" r="6" fill="url(#sg_${uid})" filter="url(#gl_${uid})"/>
      <path d="M7.2 26h18a4.8 4.8 0 0 0 .8-9.5A6.5 6.5 0 0 0 13.6 14a5.2 5.2 0 0 0-6.4 12z" fill="url(#cf_${uid})" stroke="rgba(255,255,255,0.68)" stroke-width="0.65"/>
    </svg>`;
  }
  if (isNight) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
      <circle cx="19" cy="18" r="13.5" fill="#7dd3fc" opacity="0.14"/>
      <path d="M21 7.6a9.8 9.8 0 1 0 9.8 13.4A8.1 8.1 0 0 1 21 7.6z" fill="url(#mn_${uid})" filter="url(#gl_${uid})"/>
      <circle cx="28" cy="9.2" r="1.25" fill="#fde047" filter="url(#gl_${uid})"/>
      <circle cx="10.2" cy="11.2" r="1.05" fill="#bae6fd"/>
      <circle cx="29" cy="24.5" r="0.95" fill="#bae6fd"/>
    </svg>`;
  }
  return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">${defs}
    <circle cx="18" cy="18" r="15" fill="url(#sh_${uid})"/>
    <circle cx="18" cy="18" r="8.4" fill="url(#sg_${uid})" filter="url(#gl_${uid})"/>
    <g stroke="#fde047" stroke-width="1.9" stroke-linecap="round" opacity="0.92">
      <line x1="18" y1="2.8" x2="18" y2="6.2"/><line x1="18" y1="29.8" x2="18" y2="33.2"/>
      <line x1="2.8" y1="18" x2="6.2" y2="18"/><line x1="29.8" y1="18" x2="33.2" y2="18"/>
      <line x1="7.3" y1="7.3" x2="9.8" y2="9.8"/><line x1="26.2" y1="26.2" x2="28.7" y2="28.7"/>
      <line x1="28.7" y1="7.3" x2="26.2" y2="9.8"/><line x1="9.8" y1="26.2" x2="7.3" y2="28.7"/>
    </g>
  </svg>`;
}

export function getCrystalSVG(crystalType, size = 32) {
  const t = String(crystalType || '').toLowerCase();
  const s = size;
  if (t.includes('sütun') || t.includes('iğne')) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">
      <g stroke="#7dd3fc" stroke-width="1.6" fill="rgba(186,230,253,0.22)" stroke-linejoin="round">
        <polygon points="10,7 15,10 15,26 10,29 5,26 5,10" transform="rotate(-18 18 18) translate(4,-1)"/>
        <polygon points="22,6 27,9 27,25 22,28 17,25 17,9" transform="rotate(14 18 18) translate(1,1)"/>
      </g>
    </svg>`;
  }
  if (t.includes('plaka')) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">
      <g transform="translate(18,18)" stroke="#bae6fd" stroke-linejoin="round">
        <polygon points="0,-13 11.2,-6.5 11.2,6.5 0,13 -11.2,6.5 -11.2,-6.5" fill="rgba(125,211,252,0.22)" stroke-width="1.5"/>
        <polygon points="0,-7.5 6.5,-3.7 6.5,3.7 0,7.5 -6.5,3.7 -6.5,-3.7" fill="rgba(224,242,254,0.34)" stroke-width="1.2"/>
        <circle cx="0" cy="0" r="1.8" fill="#ffffff" stroke="none"/>
      </g>
    </svg>`;
  }
  if (t.includes('graupel') || t.includes('bulgur')) {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">
      <g fill="#e0f2fe" stroke="#38bdf8" stroke-width="1.1">
        <circle cx="18" cy="14" r="4.5"/><circle cx="12.5" cy="21.5" r="4.2"/><circle cx="23.5" cy="21.5" r="4.2"/>
        <circle cx="18" cy="19" r="3.4" fill="#ffffff"/>
      </g>
    </svg>`;
  }
  // Ornate Hexagonal Dendrite (6 branched stellar arms)
  const arms = [0, 60, 120, 180, 240, 300]
    .map(
      (deg) => `<g transform="rotate(${deg})">
        <line x1="0" y1="0" x2="0" y2="-13" stroke="#e0f2fe" stroke-width="1.5" stroke-linecap="round"/>
        <polyline points="-3.6,-7.5 0,-4.5 3.6,-7.5" fill="none" stroke="#7dd3fc" stroke-width="1.3" stroke-linecap="round"/>
        <polyline points="-2.5,-10.5 0,-8.5 2.5,-10.5" fill="none" stroke="#bae6fd" stroke-width="1.15" stroke-linecap="round"/>
      </g>`
    )
    .join('');
  return `<svg width="${s}" height="${s}" viewBox="0 0 36 36">
    <g transform="translate(18,18)">${arms}<circle cx="0" cy="0" r="2.2" fill="#ffffff"/></g>
  </svg>`;
}

export function getMoonDiskSVG(illumPct = 50, phaseFrac = 0.5, size = 20) {
  const s = size;
  const uid = ++_svgSeq;
  const f = clamp(safeNum(illumPct, 50) / 100, 0.02, 0.99);
  const waning = phaseFrac > 0.5;
  // rx of inner terminator ellipse blends smoothly across gibbous/crescent
  const rxTerm = Math.abs(f * 2 - 1) * 9;
  const sweepLarge = f > 0.5 ? 1 : 0;
  const litPath = waning
    ? `M 12 3 A 9 9 0 0 0 12 21 A ${rxTerm.toFixed(2)} 9 0 0 ${sweepLarge} 12 3 Z`
    : `M 12 3 A 9 9 0 0 1 12 21 A ${rxTerm.toFixed(2)} 9 0 0 ${sweepLarge ? 0 : 1} 12 3 Z`;
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24">
    <defs><radialGradient id="mn_${uid}"><stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#cbd5e1"/></radialGradient></defs>
    <circle cx="12" cy="12" r="9" fill="#0f172a" stroke="rgba(226,232,240,0.45)" stroke-width="1"/>
    <path d="${litPath}" fill="url(#mn_${uid})"/>
  </svg>`;
}

export class DashboardUI {
  constructor() {
    this.unitSystem = 'metric';
    this.tempHorizon = '48h';
    this.warRoomHorizon = '48h';
    this.soundingMode = 'skewt';
    this.sectorMode = 'general';
    this._chartMeta = new Map();
    this._routeMiniMap = null;
    this._routeMapLayers = null;
    this._routeVehicleMarker = null;
    this._routeActiveReport = null;
    this._routeHoverIdx = null;
    this.sensorPressureHpa = null;
    this.hasPressureSensor = false;
    this.experienceMode = 'standard';
    this.metarObs = null;
    this.dailySpanDays = 7;
    this._lastGeminiSig = '';
    this._lastHourlyStripSig = '';
    this._lastHeroTempText = '';
    this._compassAnimState = { windKmh: 12, gustKmh: 18, dirDeg: 220, particles: [] };
    this._compassRaf = null;
    this._miniRadarRaf = null;
    this._miniRadarState = { windKmh: 15, windDirDeg: 220, precipMm: 0, snowFraction: 0, cloudPct: 40, particles: [] };
  }

  setDailySpanDays(days) {
    this.dailySpanDays = days === 10 ? 10 : 7;
  }

  setExperienceMode(mode) {
    this.experienceMode = mode === 'expert' ? 'expert' : 'standard';
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('mode-standard', this.experienceMode === 'standard');
      document.body.classList.toggle('mode-expert', this.experienceMode === 'expert');
    }
  }

  setMetarObservation(metar) {
    this.metarObs = metar || null;
  }

  setSensorPressure(payload) {
    if (payload && typeof payload === 'object') {
      const p = Number(payload.pressureHpa);
      this.hasPressureSensor = Boolean(payload.hasSensor) && Number.isFinite(p);
      this.sensorPressureHpa = this.hasPressureSensor ? p : null;
    } else {
      const p = Number(payload);
      this.hasPressureSensor = Number.isFinite(p);
      this.sensorPressureHpa = this.hasPressureSensor ? p : null;
    }
  }

  renderMetarStrip(metar, modelTempC, targetElevationM = null) {
    const strip = document.getElementById('hero-metar-strip');
    const txt = document.getElementById('hero-metar-text');
    const raw = document.getElementById('hero-metar-raw');
    if (!strip || !txt) return;

    if (!metar) {
      strip.classList.add('hidden');
      strip.classList.remove('metar-incompatible');
      return;
    }

    const elevTooFar =
      metar.isMetar &&
      metar.stationElevM !== null &&
      metar.stationElevM !== undefined &&
      Number.isFinite(Number(targetElevationM)) &&
      Math.abs(Number(metar.stationElevM) - Number(targetElevationM)) > 450;
    const distTooFar = metar.isMetar && Number.isFinite(Number(metar.distKm)) && Number(metar.distKm) > 65;

    if (metar.incompatible || elevTooFar || distTooFar) {
      strip.classList.remove('hidden');
      strip.classList.add('metar-incompatible');
      txt.textContent = metar.incompatibleLabel || 'Yakın Rakım Uyumlu İstasyon Yok';
      if (raw) {
        raw.textContent = '';
        raw.style.display = 'none';
      }
      return;
    }

    if (!Number.isFinite(Number(metar.tempC)) || (!metar.isMetar && this.experienceMode === 'standard')) {
      strip.classList.add('hidden');
      strip.classList.remove('metar-incompatible');
      return;
    }

    strip.classList.remove('hidden', 'metar-incompatible');
    const diffC = metar.tempC - safeNum(modelTempC, metar.tempC);
    const diffStr = `${diffC >= 0 ? '+' : ''}${diffC.toFixed(1)}°C`;

    if (metar.isMetar) {
      const hasElevDiff = metar.stationElevM !== null && metar.stationElevM !== undefined && Number.isFinite(Number(targetElevationM));
      const elevDiff = hasElevDiff ? Math.round(Number(metar.stationElevM) - Number(targetElevationM)) : null;
      const elevTag = elevDiff !== null ? ` • ${elevDiff >= 0 ? '+' : ''}${elevDiff} m rakım farkı` : '';
      txt.textContent = `METAR ${metar.stationId} • ${metar.distKm} km${elevTag} — ${this.fmtTemp(metar.tempC)} (Fark: ${diffStr})`;
    } else {
      txt.textContent = `Yüzey Referansı (${metar.stationId}): ${this.fmtTemp(metar.tempC)} (Fark: ${diffStr})`;
    }
    if (raw) {
      raw.textContent = metar.rawOb ? metar.rawOb : '';
      raw.style.display = metar.rawOb && this.experienceMode === 'expert' ? 'inline-block' : 'none';
    }
  }

  setUnitSystem(sys) {
    this.unitSystem = sys === 'imperial' ? 'imperial' : 'metric';
  }

  setTempHorizon(h) {
    this.tempHorizon = h === '14d' ? '14d' : '48h';
  }

  setWarRoomHorizon(h) {
    this.warRoomHorizon = h === '14d' ? '14d' : '48h';
  }

  setSoundingMode(mode) {
    this.soundingMode = mode === 'profile' ? 'profile' : 'skewt';
  }

  setSectorMode(mode) {
    this.sectorMode = mode || 'general';
  }

  fmtTemp(c, withUnit = true) {
    const val = this.unitSystem === 'imperial' ? (c * 9) / 5 + 32 : c;
    return `${val.toFixed(1)}${withUnit ? (this.unitSystem === 'imperial' ? '°F' : '°C') : ''}`;
  }

  fmtSpeed(kmh, withUnit = true) {
    const val = this.unitSystem === 'imperial' ? kmh * 0.621371 : kmh;
    return `${Math.round(val)}${withUnit ? (this.unitSystem === 'imperial' ? ' mph' : ' km/sa') : ''}`;
  }

  fmtDepth(cm, withUnit = true) {
    const val = this.unitSystem === 'imperial' ? cm * 0.393701 : cm;
    return `${val.toFixed(1)}${withUnit ? (this.unitSystem === 'imperial' ? ' in' : ' cm') : ''}`;
  }

  fmtPrecip(mm, withUnit = true) {
    const val = this.unitSystem === 'imperial' ? mm * 0.0393701 : mm;
    return `${val.toFixed(this.unitSystem === 'imperial' ? 2 : 1)}${withUnit ? (this.unitSystem === 'imperial' ? ' in' : ' mm') : ''}`;
  }

  fmtElev(m, withUnit = true) {
    const val = this.unitSystem === 'imperial' ? m * 3.28084 : m;
    return `${Math.round(val)}${withUnit ? (this.unitSystem === 'imperial' ? ' ft' : ' m') : ''}`;
  }

  _bindChartTooltip(canvas, items, formatFn, axis = 'x', onHoverIndex = null) {
    if (!canvas || !canvas.parentElement) return;
    this._chartMeta.set(canvas.id, { items, formatFn, axis, onHoverIndex });
    if (canvas.dataset.tooltipBound) return;
    canvas.dataset.tooltipBound = '1';

    const parent = canvas.parentElement;
    if (window.getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }
    canvas.style.touchAction = 'pan-y';

    let tip = parent.querySelector(':scope > .chart-tooltip');
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'chart-tooltip';
      parent.appendChild(tip);
    }

    const updateTip = (clientX, clientY) => {
      const meta = this._chartMeta.get(canvas.id);
      if (!meta || !meta.items?.length) return;
      const rect = canvas.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      const rel = meta.axis === 'y'
        ? 1 - clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1)
        : clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const idx = clamp(Math.round(rel * (meta.items.length - 1)), 0, meta.items.length - 1);
      const item = meta.items[idx];
      tip.innerHTML = meta.formatFn(item, idx);
      tip.style.display = 'block';
      _scrollAnchorY = typeof window !== 'undefined' ? window.scrollY : 0;
      const relX = clamp(clientX - parentRect.left + 10, 6, Math.max(8, parentRect.width - 210));
      const relY = clamp(clientY - parentRect.top - 52, 6, Math.max(8, parentRect.height - 64));
      tip.style.left = `${relX}px`;
      tip.style.top = `${relY}px`;
      if (typeof meta.onHoverIndex === 'function') {
        meta.onHoverIndex(idx, item);
      }
    };

    const endScrub = () => {
      canvas._isScrubbing = false;
      _isScrubbingActive = false;
      _scrollAnchorY = typeof window !== 'undefined' ? window.scrollY : 0;
    };

    canvas.addEventListener('pointerdown', (e) => {
      canvas._isScrubbing = true;
      _isScrubbingActive = true;
      _scrollAnchorY = typeof window !== 'undefined' ? window.scrollY : 0;
      updateTip(e.clientX, e.clientY);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' || canvas._isScrubbing) {
        updateTip(e.clientX, e.clientY);
      }
    });
    canvas.addEventListener('pointerup', endScrub);
    canvas.addEventListener('pointercancel', endScrub);
    canvas.addEventListener('touchstart', (e) => {
      canvas._isScrubbing = true;
      _isScrubbingActive = true;
      _scrollAnchorY = typeof window !== 'undefined' ? window.scrollY : 0;
      if (e.touches[0]) updateTip(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches[0]) updateTip(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    canvas.addEventListener('touchend', endScrub);

    canvas.addEventListener('mouseleave', () => {
      if (!canvas._isScrubbing) tip.style.display = 'none';
    });
  }

  renderStandardAtmosphereCards(analysis, bundle) {
    const grid = document.getElementById('standard-atmosphere-cards');
    if (!grid || !analysis || !bundle) return;

    const idx = analysis.nowIdx;
    const ens = analysis.ensemble;
    const cur = analysis.curSnap || {};
    const sim = analysis.curSim || {};
    const visKm = safeNum(cur.visibility, 15000) / 1000;
    const gust = safeNum(cur.wind_gusts_10m, 15);
    const temp = safeNum(cur.temperature_2m, 12);
    const appTemp = safeNum(cur.apparent_temperature, temp);
    const rh = Math.round(safeNum(cur.relative_humidity_2m, 60));
    const dew = safeNum(cur.dew_point_2m, temp - 5);
    const dp3h = safeNum(analysis.front?.delta3h, 0);
    const uv = safeNum(cur.uv_index, 1);
    const eaqi = Math.round(bundle.airQuality?.european_aqi?.[idx] ?? 24);
    const roadIce = Math.round(safeNum(sim.blackIce?.riskScore, 0));

    // 1. Yol & Sürüş Konforu
    const driveBad = roadIce >= 50 || visKm < 1.5 || gust >= 55;
    const driveWarn = roadIce >= 20 || visKm < 4 || gust >= 35 || safeNum(cur.precipitation, 0) > 0.3;
    const driveScore = driveBad ? 'Dikkat (Zorlu)' : driveWarn ? 'Orta (Dikkatli)' : 'Rahat & Açık';
    const driveDesc = driveBad
      ? `Görüş ${visKm.toFixed(1)} km, hamle ${this.fmtSpeed(gust)}, buzlanma riski %${roadIce}. Hız düşürün.`
      : driveWarn
      ? `Zeminde ıslaklık/rüzgar (${this.fmtSpeed(gust)}) var. Takip mesafesini artırın.`
      : `Görüş ${visKm.toFixed(1)} km, rüzgar ${this.fmtSpeed(gust)}. Sürüş koşulları elverişli.`;

    // 2. Basınç Değişimi & Migren/Yorgunluk Etkisi
    const absDp = Math.abs(dp3h);
    const migScore = absDp >= 2.2 ? 'Yüksek Etki' : absDp >= 1.0 ? 'Orta Etki' : 'Düşük Etki';
    const migTrend = dp3h <= -0.8 ? 'Hızlı basınç düşüşü' : dp3h >= 0.8 ? 'Basınç yükselişi' : 'Dengeli basınç';
    const migDesc = `${migTrend} (${dp3h >= 0 ? '+' : ''}${dp3h.toFixed(1)} hPa / 3 saat). ${
      absDp >= 1.5 ? 'Hassas bünyelerde baş ağrısı ve yorgunluk görülebilir.' : 'Ani basınç kaynaklı baş ağrısı riski düşük.'
    }`;

    // 3. Açık Hava & Spor Uygunluğu
    const sportBad = safeNum(cur.precipitation, 0) >= 2.0 || gust >= 50 || temp < -4 || temp > 34 || eaqi > 75;
    const sportMod = safeNum(cur.precipitation, 0) >= 0.3 || gust >= 32 || eaqi > 50 || uv >= 7;
    const sportScore = sportBad ? 'Uygun Değil' : sportMod ? 'Kısıtlı Uygun' : 'İdeal Koşullar';
    const sportDesc = `Hissedilen ${this.fmtTemp(appTemp)}, Hava Kalitesi EAQI ${eaqi}, UV ${uv.toFixed(1)}. ${
      sportBad ? 'Kapalı alan antrenmanı önerilir.' : sportMod ? 'Rüzgar/UV etkisine karşı tedbir alın.' : 'Yürüyüş ve açık hava sporu için çok uygun.'
    }`;

    // 4. Nem & Çiy Konforu
    const dewSpread = temp - dew;
    const rhLabel = rh >= 82 ? 'Nemli / Boğucu' : rh <= 30 ? 'Kuru Hava' : 'Dengeli Konfor';
    const rhDesc = `Bağıl nem %${rh}, Çiy noktası ${this.fmtTemp(dew)} (Fark ${dewSpread.toFixed(1)}°C). ${
      rh >= 82 ? 'Cam ve aynalarda yoğuşma olabilir.' : rh <= 30 ? 'Yeterli su tüketimi önerilir.' : 'İdeal iç ve dış mekan nem dengesi.'
    }`;

    const cards = [
      { ico: '🚗', title: 'Yol & Sürüş Konforu', score: driveScore, desc: driveDesc },
      { ico: '🧠', title: 'Basınç & Migren Etkisi', score: migScore, desc: migDesc },
      { ico: '🏃', title: 'Açık Hava & Spor', score: sportScore, desc: sportDesc },
      { ico: '💧', title: 'Nem & Çiy Konforu', score: rhLabel, desc: rhDesc }
    ];

    grid.innerHTML = cards
      .map(
        (c) => `
      <div class="std-life-card">
        <div class="std-life-head">
          <span class="std-life-title">${c.ico} ${c.title}</span>
          <strong class="std-life-score">${c.score}</strong>
        </div>
        <p class="std-life-desc">${c.desc}</p>
      </div>`
      )
      .join('');
  }

  renderHeaderMetrics(analysis, bundle, activeOffset = 0) {
    const idx = clamp(analysis.nowIdx + activeOffset, 0, analysis.ensemble.times.length - 1);
    const surfP = safeNum(analysis.ensemble.surface_pressure[idx], 1013);
    const pressMsl = safeNum(
      analysis.ensemble.pressure_msl?.[idx],
      surfaceToMSLP(surfP, analysis.ensemble.targetElevation || 0, analysis.ensemble.temperature_2m[idx])
    );
    const snap = {
      time: analysis.ensemble.times[idx],
      temp: analysis.ensemble.temperature_2m[idx],
      apparent: analysis.ensemble.apparent_temperature[idx],
      rh: analysis.ensemble.relative_humidity_2m[idx],
      dew: analysis.ensemble.dew_point_2m[idx],
      press: surfP,
      pressMsl,
      wind: analysis.ensemble.wind_speed_10m[idx],
      gust: analysis.ensemble.wind_gusts_10m[idx],
      windDir: analysis.ensemble.wind_direction_10m[idx],
      cape: analysis.ensemble.cape[idx],
      cloud: analysis.ensemble.cloud_cover[idx],
      swRad: analysis.ensemble.shortwave_radiation[idx],
      visKm: (analysis.ensemble.visibility[idx] / 1000).toFixed(1),
      agree: analysis.ensemble.agreementPct[idx]
    };
    const sim = analysis.simRows[idx] || analysis.curSim;

    // 24h High / Low for Apple Weather Y:..° D:..°
    const end24 = Math.min(analysis.ensemble.times.length, analysis.nowIdx + 24);
    const temps24 = analysis.ensemble.temperature_2m.slice(analysis.nowIdx, end24);
    const hi24 = temps24.length ? Math.max(...temps24) : snap.temp;
    const lo24 = temps24.length ? Math.min(...temps24) : snap.temp;

    const srcEl = document.getElementById('data-source-pill');
    const offlineBanner = document.getElementById('offline-cache-banner');
    const offlineText = document.getElementById('offline-cache-text');
    const cacheTime = bundle.cacheTimestamp
      ? new Date(bundle.cacheTimestamp).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
      : new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

    if (srcEl) {
      const fm = bundle.fusionMeta;
      const map = {
        'live-api': { text: fm?.freshnessBadge || 'Canlı Çoklu-Model API', cls: 'pill-live' },
        'cached-api': { text: fm?.freshnessBadge || `Önbellek (${cacheTime})`, cls: 'pill-cache' },
        'metno-backup': { text: fm?.freshnessBadge || `MET Norway Yedek (${cacheTime})`, cls: 'pill-cache' },
        'offline-cache': { text: fm?.freshnessBadge || `Çevrimdışı Önbellek • ${cacheTime}`, cls: 'pill-fallback' },
        'stale-cache': { text: fm?.freshnessBadge || `Çevrimdışı Önbellek • ${cacheTime}`, cls: 'pill-fallback' },
        'rate-limited-cache': { text: fm?.freshnessBadge || `Çevrimdışı Önbellek • ${cacheTime}`, cls: 'pill-fallback' },
        'physics-fallback': { text: fm?.freshnessBadge || 'Fizik Tahmini (Çevrimdışı)', cls: 'pill-fallback' }
      };
      const cfg = map[bundle.sourceMode] || map['live-api'];
      srcEl.textContent = fm?.crossValidated && bundle.sourceMode === 'live-api'
        ? `${cfg.text} • Çapraz Doğrulamalı`
        : cfg.text;
      srcEl.className = `status-pill ${cfg.cls}`;
    }

    if (offlineBanner && offlineText) {
      const fm = bundle.fusionMeta;
      const isOfflineMode =
        bundle.sourceMode === 'offline-cache' ||
        bundle.sourceMode === 'stale-cache' ||
        bundle.sourceMode === 'rate-limited-cache' ||
        bundle.sourceMode === 'physics-fallback';
      offlineBanner.classList.toggle('hidden', !isOfflineMode);
      if (isOfflineMode) {
        offlineText.textContent = bundle.sourceMode === 'physics-fallback'
          ? '📡 Çevrimdışı Mod • Deterministik Fizik Tahmini Aktif'
          : `📡 Çevrimdışı Önbellek • ${fm?.ageLabel || cacheTime} (${cacheTime})`;
      }
    }

    const gridResEl = document.getElementById('grid-res-badge');
    if (gridResEl) {
      gridResEl.textContent = bundle.gridResolutionLabel || 'ECMWF ~9 km / ICON ~7 km';
    }

    document.getElementById('hero-location-title').textContent = analysis.locationName;
    document.getElementById('hero-coords').textContent =
      `${bundle.latitude.toFixed(3)}°K, ${bundle.longitude.toFixed(3)}°D • Rakım: ${this.fmtElev(analysis.ensemble.targetElevation)}`;

    const runPill = document.getElementById('hero-run-pill');
    if (runPill) runPill.textContent = `NWP Run ${analysis.nwpRunCycle || '00Z'}`;

    const mosPill = document.getElementById('hero-mos-pill');
    if (mosPill) mosPill.textContent = `NWP İç Tutarlılık Sapması: ${analysis.verification.ensemble.rmseTempC}°C`;

    const agreePill = document.getElementById('hero-agreement-pill');
    if (agreePill) {
      agreePill.textContent = this.experienceMode === 'expert' && analysis.ensembleMemberCount > 0
        ? `Ensemble (${analysis.ensembleMemberCount} Üye) • Uzlaşı %${snap.agree}`
        : `Model Uzlaşısı: %${snap.agree}`;
    }

    const ensMeta = document.getElementById('ensemble-source-meta');
    if (ensMeta) {
      const mosSrc = analysis.verification.source === 'previous-runs-hindcast' ? '72s Önceki Koşu Tutarlılığı' : 'Model Uzlaşı Tutarlılığı';
      const ensSrc = analysis.ensembleSourceMode === 'live-ensemble' ? `${analysis.ensembleMemberCount} Üye Canlı Ensemble API` : 'Sentetik Ensemble';
      ensMeta.textContent = `${mosSrc} • ${ensSrc}`;
    }

    document.getElementById('hero-active-time').textContent = snap.time.replace('T', ' ');

    const iconSlot = document.getElementById('hero-weather-icon');
    if (iconSlot) {
      iconSlot.innerHTML = getHeroWeatherArtHTML(sim.phase, snap.cloud, snap.swRad < 15, snap.cape);
    }

    // Dynamic Weather-Reactive UI Atmospheric Mood
    let mood = 'clear-day';
    const sunAlt = Number(analysis.celestial?.sunAltDeg ?? 15);
    if (snap.cape >= 450 && sim.phase !== PRECIP_PHASES.NONE) mood = 'storm';
    else if (sim.phase === PRECIP_PHASES.DRY_SNOW || sim.phase === PRECIP_PHASES.WET_SNOW) mood = 'snow';
    else if (sim.phase !== PRECIP_PHASES.NONE) mood = 'rain';
    else if (sunAlt < -4) mood = 'clear-night';
    else if (sunAlt <= 10) mood = 'golden-hour';
    if (document.body) document.body.dataset.atmosMood = mood;

    const heroTempEl = document.getElementById('hero-temp');
    const nextTempStr = `${this.fmtTemp(snap.temp, false)}°`;
    if (heroTempEl) {
      if (this._lastHeroTempText && this._lastHeroTempText !== nextTempStr) {
        heroTempEl.classList.remove('odometer-pop');
        void heroTempEl.offsetWidth;
        heroTempEl.classList.add('odometer-pop');
      }
      this._lastHeroTempText = nextTempStr;
      heroTempEl.textContent = nextTempStr;
    }
    document.getElementById('hero-phase-badge').textContent = sim.phase === PRECIP_PHASES.NONE
      ? (snap.cloud >= 75 ? 'Çok Bulutlu' : snap.cloud >= 30 ? 'Parçalı Bulutlu' : 'Açık Gökyüzü')
      : sim.phase;
    const hlEl = document.getElementById('hero-high-low');
    if (hlEl) hlEl.textContent = `Y:${this.fmtTemp(hi24, false)}° D:${this.fmtTemp(lo24, false)}°`;
    const popNow = Math.round(safeNum(analysis.ensemble.precipProbPct?.[idx], 0));
    document.getElementById('hero-feels').textContent = this.experienceMode === 'expert'
      ? `Hissedilen ${this.fmtTemp(snap.apparent)} • Yaş Hazne (Tw) ${this.fmtTemp(sim.wetBulbC)}`
      : `Hissedilen ${this.fmtTemp(snap.apparent)} • Yağış Olasılığı %${popNow}`;

    if (this.metarObs) {
      this.renderMetarStrip(this.metarObs, snap.temp, analysis.ensemble.targetElevation);
    }

    const elevSlider = document.getElementById('live-elev-slider');
    const elevVal = document.getElementById('live-elev-val');
    const elevDelta = document.getElementById('live-elev-delta');
    if (elevSlider && document.activeElement !== elevSlider) {
      elevSlider.value = String(Math.round(clamp(analysis.ensemble.targetElevation, 0, 3500)));
    }
    if (elevVal) elevVal.textContent = this.fmtElev(analysis.ensemble.targetElevation);
    if (elevDelta) {
      const offC = analysis.ensemble.lapseOffsetC;
      elevDelta.textContent = `Lapse: ${offC >= 0 ? '+' : ''}${offC}°C`;
    }

    const aqIdx = clamp(idx, 0, (bundle.airQuality?.european_aqi?.length || 1) - 1);
    const eaqi = bundle.airQuality?.european_aqi?.[aqIdx] ?? 24;
    const pm25 = bundle.airQuality?.pm2_5?.[aqIdx] ?? 10;

    const sensorBadge = document.getElementById('baro-sensor-badge');
    const trendTxt = `${analysis.front.delta3h >= 0 ? '+' : ''}${analysis.front.delta3h} hPa/3s`;
    document.getElementById('kpi-pressure-sub').textContent = trendTxt;
    const baroTrendBadge = document.getElementById('baro-trend-badge');
    if (baroTrendBadge) baroTrendBadge.textContent = trendTxt;
    const baroDialReadout = document.getElementById('baro-dial-readout');
    const baroSensorInline = document.getElementById('baro-sensor-inline');
    const isHighAltitude = Math.abs(snap.pressMsl - snap.press) >= 8;

    if (this.hasPressureSensor && this.sensorPressureHpa !== null) {
      const diffP = this.sensorPressureHpa - snap.press;
      document.getElementById('kpi-pressure').textContent = `Sensör: ${this.sensorPressureHpa.toFixed(1)} hPa`;
      if (baroDialReadout) baroDialReadout.textContent = `${snap.pressMsl.toFixed(1)} hPa (QNH)`;
      if (baroSensorInline) baroSensorInline.textContent = `Sensör Farkı: ${diffP >= 0 ? '+' : ''}${diffP.toFixed(1)} hPa`;
      if (sensorBadge) {
        sensorBadge.textContent = `Fark: ${diffP >= 0 ? '+' : ''}${diffP.toFixed(1)} hPa`;
        sensorBadge.classList.remove('hidden');
      }
    } else {
      document.getElementById('kpi-pressure').textContent = isHighAltitude
        ? `${snap.pressMsl.toFixed(1)} hPa`
        : `${snap.press.toFixed(1)} hPa`;
      if (isHighAltitude) {
        document.getElementById('kpi-pressure-sub').textContent = `İstasyon ${snap.press.toFixed(0)} hPa • ${trendTxt}`;
      }
      if (baroDialReadout) baroDialReadout.textContent = `${snap.pressMsl.toFixed(1)} hPa`;
      if (baroSensorInline) {
        baroSensorInline.textContent = isHighAltitude
          ? `QNH • İstasyon: ${snap.press.toFixed(1)} hPa`
          : 'Deniz Seviyesi (QNH)';
      }
      if (sensorBadge) {
        sensorBadge.classList.add('hidden');
      }
    }
    const windText = `${this.fmtSpeed(snap.wind)} (${Math.round(snap.windDir)}°)`;
    document.getElementById('kpi-wind').textContent = windText;
    const windDialReadout = document.getElementById('wind-dial-readout');
    if (windDialReadout) windDialReadout.textContent = windText;
    const windDialSub = document.getElementById('wind-dial-sub');
    if (windDialSub) windDialSub.textContent = `Hamle: ${this.fmtSpeed(snap.gust)}`;

    document.getElementById('kpi-wind-sub').textContent = this.experienceMode === 'expert'
      ? `Hamle: ${this.fmtSpeed(snap.gust)} • 850hPa ${this.fmtSpeed(analysis.ensemble.wind_speed_850hPa[idx])}`
      : `Hamle: ${this.fmtSpeed(snap.gust)}`;
    document.getElementById('kpi-humidity').textContent = `Nem %${Math.round(snap.rh)} • Çiy ${this.fmtTemp(snap.dew)}`;
    document.getElementById('kpi-humidity-sub').textContent = `Bulut Tabanı (LCL): ${this.fmtElev(analysis.sector.aviation.lclMeters)}`;
    document.getElementById('kpi-aq').textContent = `EAQI ${Math.round(eaqi)} • PM2.5 ${pm25}`;
    document.getElementById('kpi-aq-sub').textContent = `CAPE: ${Math.round(snap.cape)} J/kg • Görüş: ${snap.visKm} km`;

    // Editorial Zero-Box Telemetry Strip readouts
    const uvVal = safeNum(analysis.ensemble.uv_index?.[idx], 0).toFixed(1);
    const edWind = document.getElementById('ed-wind');
    const edHumidity = document.getElementById('ed-humidity');
    const edPressure = document.getElementById('ed-pressure');
    const edUv = document.getElementById('ed-uv');
    const edFeels = document.getElementById('ed-feels');
    if (edWind) edWind.textContent = `${this.fmtSpeed(snap.wind)} • ${Math.round(snap.windDir)}°`;
    if (edHumidity) edHumidity.textContent = `%${Math.round(snap.rh)} • ${this.fmtTemp(snap.dew, false)}°`;
    if (edPressure) edPressure.textContent = `${snap.pressMsl.toFixed(0)} hPa`;
    if (edUv) edUv.textContent = `${uvVal} • EAQI ${Math.round(eaqi)}`;
    if (edFeels) edFeels.textContent = `${this.fmtTemp(snap.apparent, false)}° (Tw ${this.fmtTemp(sim.wetBulbC, false)}°)`;

    // Desktop Ambient Glance Cards (#ed-glance-next-hours & #ed-glance-sky)
    const glanceHours = document.getElementById('ed-glance-next-hours');
    if (glanceHours && Array.isArray(analysis.ensemble?.times)) {
      const slots = [1, 2, 3, 4]
        .map((step) => idx + step)
        .filter((i) => i < analysis.ensemble.times.length)
        .map((i) => {
          const tStr = String(analysis.ensemble.times[i] || '').slice(11, 16) || '--:--';
          const tempH = this.fmtTemp(analysis.ensemble.temperature_2m?.[i] ?? snap.temp, false);
          const popH = Math.round(safeNum(analysis.ensemble.precipProbPct?.[i], 0));
          const cH = safeNum(analysis.ensemble.cloud_cover?.[i], 30);
          const radH = safeNum(analysis.ensemble.shortwave_radiation?.[i], 0);
          const capeH = safeNum(analysis.ensemble.cape?.[i], 0);
          const simH = analysis.simRows?.[i];
          const svg = getWeatherIconSVG(simH?.phase || PRECIP_PHASES.NONE, cH, radH < 15, capeH, 24);
          return `<button type="button" class="ed-glance-hour-pill" data-sheet-jump="1">
            <span class="ed-glance-hr-time">${tStr}</span>
            <span aria-hidden="true">${svg}</span>
            <strong class="ed-glance-hr-temp">${tempH}°</strong>
            <span class="ed-glance-hr-pop">%${popH}</span>
          </button>`;
        });
      if (slots.length) {
        glanceHours.innerHTML = slots.join('');
        glanceHours.querySelectorAll('.ed-glance-hour-pill').forEach((pill) => {
          pill.addEventListener('click', () => {
            document.getElementById('forecast-sheet-toggle')?.click();
          });
        });
      }
    }

    const glanceSky = document.getElementById('ed-glance-sky');
    const glanceBadge = document.getElementById('ed-glance-sky-badge');
    if (glanceBadge) glanceBadge.textContent = `Uzlaşı %${snap.agree}`;
    if (glanceSky) {
      const sunriseStr = analysis.celestial?.sunrise || analysis.celestial?.sunriseStr || '--:--';
      const sunsetStr = analysis.celestial?.sunset || analysis.celestial?.sunsetStr || '--:--';
      glanceSky.innerHTML = `
        <div class="ed-glance-stat"><span>Bulut Tavanı</span><strong>%${Math.round(snap.cloud)} örtü</strong></div>
        <div class="ed-glance-stat"><span>Görüş Mesafesi</span><strong>${snap.visKm} km</strong></div>
        <div class="ed-glance-stat"><span>Gündüz / Batış</span><strong>${sunriseStr} • ${sunsetStr}</strong></div>
        <div class="ed-glance-stat"><span>Bulut Tabanı (LCL)</span><strong>${this.fmtElev(analysis.sector?.aviation?.lclMeters || 600)}</strong></div>
      `;
    }

    this.renderWindCompass(snap.wind, snap.gust, snap.windDir);
    this.renderBarometerDial(snap.pressMsl, analysis.front.delta3h, snap.press);
    this.renderPressureSparkline(analysis.ensemble.pressure_msl || analysis.ensemble.surface_pressure, idx);
    this.renderOverviewRadarPreview({
      windKmh: snap.wind,
      windDirDeg: snap.windDir,
      precipMm: analysis.ensemble.precipitation[idx],
      snowFraction: sim.snowFraction ?? 0,
      cloudPct: snap.cloud,
      cityName: analysis.locationName,
      tempC: snap.temp,
      lat: bundle.latitude,
      lon: bundle.longitude
    });
  }

  renderPressureSparkline(pressures, idx) {
    const canvas = document.getElementById('pressure-sparkline-canvas');
    if (!canvas || !Array.isArray(pressures)) return;
    const rect = canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect?.width || 160));
    const h = 44;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const start = Math.max(0, idx - 6);
    const pts = [];
    for (let i = start; i <= idx && i < pressures.length; i++) {
      pts.push(safeNum(pressures[i], 1013));
    }
    if (pts.length < 2) return;

    const minP = Math.min(...pts) - 0.8;
    const maxP = Math.max(...pts) + 0.8;
    const padX = 6;
    const padY = 6;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;
    const xOf = (i) => padX + (i / (pts.length - 1)) * plotW;
    const yOf = (p) => padY + plotH - ((p - minP) / Math.max(0.5, maxP - minP)) * plotH;

    const delta = pts[pts.length - 1] - pts[0];
    const lineCol = delta <= -1.2 ? '#fb7185' : delta >= 1.0 ? '#34d399' : '#38bdf8';

    ctx.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(p));
      else ctx.lineTo(xOf(i), yOf(p));
    });
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.lineTo(xOf(pts.length - 1), h - 2);
    ctx.lineTo(xOf(0), h - 2);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, delta <= -1.2 ? 'rgba(251, 113, 133, 0.28)' : 'rgba(56, 189, 248, 0.26)');
    g.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = g;
    ctx.fill();

    const lx = xOf(pts.length - 1);
    const ly = yOf(pts[pts.length - 1]);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(lx, ly, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.font = '600 9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('6s Basınç Trendi', 4, 10);
  }

  renderOverviewRadarPreview(info) {
    Object.assign(this._miniRadarState, info);
    const statusEl = document.getElementById('radar-mini-status');
    const metaEl = document.getElementById('radar-mini-meta');
    if (statusEl) {
      statusEl.textContent = info.precipMm >= 0.15
        ? (info.snowFraction >= 0.4 ? '❄️ Aktif Kar Ekosu' : '🌧️ Aktif Yağış Radarı')
        : info.cloudPct >= 65
        ? '☁️ Bulut & Rüzgar Akışı'
        : '💨 Rüzgar Akışı';
    }
    if (metaEl) {
      metaEl.textContent = `${info.cityName || ''} • ${this.fmtSpeed(info.windKmh)} • ${this.fmtPrecip(info.precipMm)}`;
    }

    const canvas = document.getElementById('overview-radar-preview');
    if (!canvas) return;
    if (!this._miniRadarState.particles.length) {
      this._miniRadarState.particles = Array.from({ length: 42 }, () => ({
        x: Math.random(),
        y: Math.random(),
        life: Math.random()
      }));
    }

    const drawFrame = (dt) => {
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (!rect || rect.width < 40) return;
      const w = Math.floor(rect.width);
      const h = Math.max(200, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Vector coastal projection around active city (approx. +-3.8 deg)
      const cx = w / 2;
      const cy = h / 2;
      const st = this._miniRadarState;
      ctx.fillStyle = '#071429';
      ctx.fillRect(0, 0, w, h);

      const cLat = safeNum(st.lat, 41.0082);
      const cLon = safeNum(st.lon, 28.9784);
      const cosLat = Math.max(0.25, Math.cos((cLat * Math.PI) / 180));
      const degSpanY = 6.2;
      const pxPerDegLat = h / degSpanY;
      const pxPerDegLon = pxPerDegLat * cosLat;
      const projX = (lon) => cx + (lon - cLon) * pxPerDegLon;
      const projY = (lat) => cy - (lat - cLat) * pxPerDegLat;

      try {
        const atlas = getMiniRadarAtlas();
        ctx.save();
        ctx.beginPath();
        for (const pts of atlas.landRings) {
          if (!pts || pts.length < 3) continue;
          let near = false;
          for (let k = 0; k < pts.length; k += Math.max(1, Math.floor(pts.length / 18))) {
            if (Math.abs(pts[k][0] - cLon) < 16 && Math.abs(pts[k][1] - cLat) < 12) {
              near = true;
              break;
            }
          }
          if (!near) continue;
          ctx.moveTo(projX(pts[0][0]), projY(pts[0][1]));
          for (let k = 1; k < pts.length; k++) ctx.lineTo(projX(pts[k][0]), projY(pts[k][1]));
          ctx.closePath();
        }
        ctx.fillStyle = 'rgba(20, 46, 74, 0.72)';
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.56)';
        ctx.lineWidth = 1.1;
        ctx.stroke();

        ctx.beginPath();
        for (const pts of atlas.borderLines) {
          if (!pts || pts.length < 2) continue;
          if (Math.abs(pts[0][0] - cLon) > 14 || Math.abs(pts[0][1] - cLat) > 10) continue;
          ctx.moveTo(projX(pts[0][0]), projY(pts[0][1]));
          for (let k = 1; k < pts.length; k++) ctx.lineTo(projX(pts[k][0]), projY(pts[k][1]));
        }
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
        ctx.restore();
      } catch (_) {}

      // Radar range rings & azimuth crosshairs
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.lineWidth = 1;
      [0.26, 0.52, 0.80].forEach((f, rIdx) => {
        const rr = Math.min(w, h) * 0.56 * f;
        ctx.beginPath();
        ctx.arc(cx, cy, rr, 0, Math.PI * 2);
        ctx.stroke();
        if (rIdx < 2) {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.font = '600 8px -apple-system, sans-serif';
          ctx.fillText(rIdx === 0 ? '50km' : '150km', cx + rr - 14, cy - 3);
        }
      });
      ctx.beginPath();
      ctx.moveTo(cx - 18, cy);
      ctx.lineTo(cx + 18, cy);
      ctx.moveTo(cx, cy - 18);
      ctx.lineTo(cx, cy + 18);
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.24)';
      ctx.stroke();

      // Multi-cell dBZ radar echoes
      if (st.precipMm >= 0.05 || st.cloudPct >= 40) {
        const echoAlpha = clamp(st.precipMm * 0.18 + st.cloudPct * 0.0028, 0.14, 0.62);
        const cells = [
          { dx: -0.14, dy: -0.12, scale: 0.45, core: st.snowFraction >= 0.4 ? '186, 230, 253' : '52, 211, 153' },
          { dx: 0.18, dy: 0.08, scale: 0.34, core: st.precipMm > 1.5 ? '251, 191, 36' : '56, 189, 248' }
        ];
        cells.forEach((cell) => {
          const ex = cx + w * cell.dx;
          const ey = cy + h * cell.dy;
          const radGrad = ctx.createRadialGradient(ex, ey, 6, ex, ey, w * cell.scale);
          radGrad.addColorStop(0, `rgba(${cell.core}, ${echoAlpha.toFixed(2)})`);
          radGrad.addColorStop(0.55, `rgba(56, 189, 248, ${(echoAlpha * 0.42).toFixed(2)})`);
          radGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = radGrad;
          ctx.fillRect(0, 0, w, h);
        });
      }

      // Flowing wind streamlines
      const rad = ((safeNum(st.windDirDeg, 220) + 180) * Math.PI) / 180;
      const speedPx = clamp(safeNum(st.windKmh, 15) * 2.2, 18, 95);
      const vx = Math.sin(rad) * speedPx;
      const vy = -Math.cos(rad) * speedPx;
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
      ctx.lineWidth = 1.5;
      st.particles.forEach((p) => {
        p.x += (vx * dt) / w;
        p.y += (vy * dt) / h;
        if (p.x > 1.05 || p.x < -0.05 || p.y > 1.05 || p.y < -0.05) {
          p.x = Math.random();
          p.y = Math.random();
        }
        const px = p.x * w;
        const py = p.y * h;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - vx * 0.14, py - vy * 0.14);
        ctx.stroke();
      });

      // Center station beacon
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.stroke();

      if (st.cityName) {
        ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
        ctx.font = '700 10px -apple-system, sans-serif';
        ctx.fillText(st.cityName, cx + 10, cy - 8);
      }
    };

    if (this._miniRadarRaf) cancelAnimationFrame(this._miniRadarRaf);
    let lastTs = 0;
    const step = (ts) => {
      const reduced = document.body?.classList.contains('reduced-motion');
      const overviewActive = document.getElementById('tab-overview')?.classList.contains('active');
      if (!overviewActive) {
        this._miniRadarRaf = null;
        return;
      }
      if (!lastTs || ts - lastTs >= 45) {
        const dt = lastTs ? Math.min(0.06, (ts - lastTs) / 1000) : 0.03;
        lastTs = ts;
        drawFrame(reduced ? 0 : dt);
        if (reduced) {
          this._miniRadarRaf = null;
          return;
        }
      }
      this._miniRadarRaf = requestAnimationFrame(step);
    };
    drawFrame(0);
    if (!document.body?.classList.contains('reduced-motion')) {
      this._miniRadarRaf = requestAnimationFrame(step);
    }
  }

  renderWindCompass(windKmh, gustKmh, dirDeg) {
    const canvas = document.getElementById('wind-compass-canvas');
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const size = 170;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const r = 68;

    // Apple Watch depth backdrop gradient + subtle glass bevel
    const dialGrad = ctx.createRadialGradient(cx, cy - 18, 8, cx, cy, r);
    dialGrad.addColorStop(0, 'rgba(30, 41, 59, 0.72)');
    dialGrad.addColorStop(1, 'rgba(8, 13, 25, 0.92)');
    ctx.fillStyle = dialGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Outer tick ring (72 ticks)
    for (let i = 0; i < 72; i++) {
      const ang = (i * 5 * Math.PI) / 180;
      const major = i % 18 === 0;
      const med = i % 6 === 0;
      const rIn = major ? r - 10 : med ? r - 7 : r - 4;
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.24)';
      ctx.lineWidth = major ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * (r - 2), cy + Math.sin(ang) * (r - 2));
      ctx.stroke();
    }

    // Cardinal letters K/D/G/B
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = '700 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('K', cx, cy - r + 18);
    ctx.fillText('G', cx, cy + r - 18);
    ctx.fillText('D', cx + r - 18, cy);
    ctx.fillText('B', cx - r + 18, cy);

    // Direction needle with active glow (meteorological direction: wind blows FROM dirDeg)
    const rad = ((safeNum(dirDeg, 0) - 90) * Math.PI) / 180;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    ctx.shadowBlur = 10;
    ctx.shadowColor = 'rgba(56, 189, 248, 0.78)';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(-r + 22, 0);
    ctx.lineTo(r - 12, 0);
    ctx.stroke();

    // Arrowhead at FROM direction
    ctx.fillStyle = '#7dd3fc';
    ctx.beginPath();
    ctx.moveTo(r - 7, 0);
    ctx.lineTo(r - 19, -5.5);
    ctx.lineTo(r - 19, 5.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Center frosted complication badge
    const cGrad = ctx.createRadialGradient(cx, cy - 8, 2, cx, cy, 30);
    cGrad.addColorStop(0, 'rgba(30, 41, 59, 0.94)');
    cGrad.addColorStop(1, 'rgba(12, 18, 32, 0.94)');
    ctx.fillStyle = cGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, 29, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 16px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`${Math.round(this.unitSystem === 'imperial' ? windKmh * 0.621371 : windKmh)}`, cx, cy - 6);
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(this.unitSystem === 'imperial' ? 'mph' : 'km/sa', cx, cy + 8);
    ctx.fillStyle = '#7dd3fc';
    ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`H:${Math.round(this.unitSystem === 'imperial' ? gustKmh * 0.621371 : gustKmh)}`, cx, cy + 20);

    // Subtle live directional wind particle streaks around dial rim
    const flowRad = ((safeNum(dirDeg, 0) + 180 - 90) * Math.PI) / 180;
    const fx = Math.cos(flowRad);
    const fy = Math.sin(flowRad);
    const tNow = performance.now() / 1000;
    const reduced = document.body?.classList.contains('reduced-motion');
    const streakSpeed = reduced ? 0 : clamp(windKmh / 14, 0.5, 2.8);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 6, 0, Math.PI * 2);
    ctx.clip();
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.32)';
    ctx.lineWidth = 1.25;
    for (let k = 0; k < 6; k++) {
      const phase = ((tNow * streakSpeed + k * 0.27) % 1) * 2 - 1;
      const px = cx + fx * phase * 48 + (-fy) * ((k - 2.5) * 14);
      const py = cy + fy * phase * 48 + fx * ((k - 2.5) * 14);
      ctx.beginPath();
      ctx.moveTo(px - fx * 6, py - fy * 6);
      ctx.lineTo(px + fx * 6, py + fy * 6);
      ctx.stroke();
    }
    ctx.restore();
  }

  renderBarometerDial(pressureHpa, delta3h) {
    const canvas = document.getElementById('barometer-dial-canvas');
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const size = 170;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2 + 6;
    const r = 64;
    const startA = Math.PI * 0.78;
    const endA = Math.PI * 2.22;

    // Depth radial backdrop disc
    const bg = ctx.createRadialGradient(cx, cy - 18, 6, cx, cy, r + 4);
    bg.addColorStop(0, 'rgba(30, 41, 59, 0.68)');
    bg.addColorStop(1, 'rgba(8, 13, 25, 0.90)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Arc track
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 8.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, startA, endA);
    ctx.stroke();

    // Ticks along 980..1040 hPa
    for (let p = 980; p <= 1040; p += 5) {
      const f = (p - 980) / 60;
      const a = startA + f * (endA - startA);
      const isMajor = p % 15 === 0;
      ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.28)';
      ctx.lineWidth = isMajor ? 1.7 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 14), cy + Math.sin(a) * (r - 14));
      ctx.lineTo(cx + Math.cos(a) * (r - 8), cy + Math.sin(a) * (r - 8));
      ctx.stroke();
    }

    // Active progress arc & glowing needle
    const pClamped = clamp(safeNum(pressureHpa, 1013), 980, 1040);
    const frac = (pClamped - 980) / 60;
    const needleA = startA + frac * (endA - startA);

    const arcGrad = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
    arcGrad.addColorStop(0, '#fb7185');
    arcGrad.addColorStop(0.5, '#38bdf8');
    arcGrad.addColorStop(1, '#34d399');
    ctx.save();
    ctx.shadowBlur = 8;
    ctx.shadowColor = 'rgba(56, 189, 248, 0.45)';
    ctx.strokeStyle = arcGrad;
    ctx.lineWidth = 8.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, startA, needleA);
    ctx.stroke();
    ctx.restore();

    // Glowing needle
    ctx.save();
    ctx.shadowBlur = 10;
    ctx.shadowColor = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(needleA) * 24, cy + Math.sin(needleA) * 24);
    ctx.lineTo(cx + Math.cos(needleA) * (r + 1), cy + Math.sin(needleA) * (r + 1));
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 18px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`${Math.round(pressureHpa)}`, cx, cy - 8);
    ctx.fillStyle = 'rgba(255,255,255,0.62)';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('hPa', cx, cy + 8);

    const arrow = delta3h <= -0.4 ? '↓ Düşüyor' : delta3h >= 0.4 ? '↑ Yükseliyor' : '→ Sabit';
    ctx.fillStyle = delta3h <= -1.2 ? '#fb7185' : delta3h >= 1.0 ? '#34d399' : '#7dd3fc';
    ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(arrow, cx, cy + 25);

    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('980', cx - 42, cy + 47);
    ctx.fillText('1040', cx + 42, cy + 47);
  }

  renderNowcast60m(analysis, activeOffset = 0) {
    const canvas = document.getElementById('nowcast-canvas');
    const summaryEl = document.getElementById('nowcast-summary-text');
    const wrapEl = document.getElementById('nowcast-wrap');
    const dryEl = document.getElementById('nowcast-dry-strip');
    if (!canvas) return;

    const idx = clamp(analysis.nowIdx + activeOffset, 0, analysis.ensemble.times.length - 1);
    const nextIdx = Math.min(analysis.ensemble.times.length - 1, idx + 1);
    const p0 = safeNum(analysis.ensemble.precipitation[idx], 0);
    const p1 = safeNum(analysis.ensemble.precipitation[nextIdx], p0);
    const cape = safeNum(analysis.ensemble.cape[idx], 0);
    const sim = analysis.simRows[idx] || {};
    const isSnow = (sim.snowFraction ?? 0) >= 0.45;

    // 24 bars (each 2.5 min across 60 min)
    const bars = [];
    for (let b = 0; b < 24; b++) {
      const f = b / 23;
      const base = p0 + (p1 - p0) * f;
      const pulse = base > 0.05 ? 0.82 + 0.34 * Math.sin(b * 0.75 + idx) * (cape > 200 ? 1.2 : 0.65) : 0;
      bars.push(clamp(base * pulse, 0, 15));
    }

    const maxBar = Math.max(...bars);
    if (maxBar < 0.06) {
      if (wrapEl) wrapEl.classList.add('hidden');
      if (dryEl) {
        dryEl.classList.remove('hidden');
        dryEl.textContent = '☁️ Önümüzdeki 60 dakika yağış beklenmiyor';
      }
      if (summaryEl) summaryEl.textContent = 'Kuru Pencere';
      return;
    }

    if (wrapEl) wrapEl.classList.remove('hidden');
    if (dryEl) dryEl.classList.add('hidden');

    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 68;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const maxP = Math.max(1.5, ...bars);
    const padL = 8;
    const padR = 8;
    const plotW = w - padL - padR;
    const plotH = h - 22;
    const bw = Math.max(4, plotW / 24 - 4);

    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.moveTo(padL, plotH + 4);
    ctx.lineTo(w - padR, plotH + 4);
    ctx.stroke();

    bars.forEach((val, b) => {
      const x = padL + (b / 24) * plotW + 2;
      const bh = val > 0.04 ? Math.max(4, (val / maxP) * (plotH - 6)) : 2;
      const barGrad = ctx.createLinearGradient(0, plotH + 4 - bh, 0, plotH + 4);
      if (isSnow) {
        barGrad.addColorStop(0, '#e0f2fe');
        barGrad.addColorStop(1, 'rgba(125, 211, 252, 0.35)');
      } else {
        barGrad.addColorStop(0, '#38bdf8');
        barGrad.addColorStop(1, 'rgba(14, 165, 233, 0.32)');
      }
      ctx.fillStyle = val <= 0.04 ? 'rgba(255,255,255,0.12)' : barGrad;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, plotH + 4 - bh, bw, bh, 3);
      else ctx.rect(x, plotH + 4 - bh, bw, bh);
      ctx.fill();
    });

    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
    ['Şimdi', '15d', '30d', '45d', '60d'].forEach((lbl, k) => {
      const x = padL + (k / 4) * (plotW - 22);
      ctx.fillText(lbl, x, h - 4);
    });

    if (summaryEl) {
      const intens = maxBar >= 4 ? 'Yoğun' : maxBar >= 1.2 ? 'Orta şiddette' : 'Hafif';
      summaryEl.textContent = `60 dk Nowcast: ${intens} ${isSnow ? 'kar' : 'yağış'} (~${maxBar.toFixed(1)} mm/sa)`;
    }
  }

  renderGeminiHeroSummary(geminiSummary) {
    if (!geminiSummary) return;
    const esc = (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const sig = `${geminiSummary.source}|${geminiSummary.oneLiner}|${geminiSummary.confidencePct}|${geminiSummary.actions?.clothing}|${geminiSummary.actions?.outdoorWalk}|${geminiSummary.actions?.precipAlert}`;
    if (this._lastGeminiSig === sig) return;
    this._lastGeminiSig = sig;

    const confEl = document.getElementById('gemini-confidence-pill');
    const lineEl = document.getElementById('gemini-one-liner');
    const pillsEl = document.getElementById('gemini-action-pills');

    if (confEl) {
      const srcTag = geminiSummary.source === 'gemini-live-api' ? 'Gemini API' : 'Füzyon AI';
      confEl.textContent = `${srcTag} • ${geminiSummary.confidenceBadge}`;
    }
    if (lineEl) {
      lineEl.textContent = geminiSummary.oneLiner;
    }
    if (pillsEl && geminiSummary.actions) {
      const items = [
        { icon: '🧥', label: 'Giyim', text: geminiSummary.actions.clothing },
        { icon: '🥾', label: 'Dış Mekan', text: geminiSummary.actions.outdoorWalk },
        { icon: '☔', label: 'Uyarı', text: geminiSummary.actions.precipAlert }
      ];
      pillsEl.innerHTML = items
        .map(
          (it) => `
        <div class="gemini-action-chip">
          <span class="gac-title">${it.icon} ${esc(it.label)}</span>
          <span class="gac-text">${esc(it.text)}</span>
        </div>`
        )
        .join('');
    }
  }

  renderHourlyScrubCanvas(analysis, activeOffset = 0, onSelectOffset = null, onHoverOffset = null) {
    const echartsHost = document.getElementById('hourly-echarts-host');
    const canvas = document.getElementById('hourly-scrub-canvas');
    const hud = document.getElementById('hourly-scrub-hud');
    if (!canvas && !echartsHost) return;
    const hostParent = (echartsHost || canvas).parentElement;
    const rect = hostParent.getBoundingClientRect();
    if (rect.width < 20) return;

    const hours = [];
    for (let off = 0; off < 24; off++) {
      const idx = analysis.nowIdx + off;
      if (idx >= analysis.ensemble.times.length) break;
      const sim = analysis.simRows[idx] || {};
      hours.push({
        off,
        time: analysis.ensemble.times[idx],
        temp: analysis.ensemble.temperature_2m[idx],
        apparent: safeNum(analysis.ensemble.apparent_temperature?.[idx], analysis.ensemble.temperature_2m[idx]),
        precip: analysis.ensemble.precipitation[idx],
        pop: clamp(safeNum(analysis.ensemble.precipProbPct?.[idx], 0), 0, 100),
        wind: analysis.ensemble.wind_speed_10m[idx],
        rh: Math.round(safeNum(analysis.ensemble.relative_humidity_2m?.[idx], 60)),
        uv: Number(safeNum(analysis.ensemble.uv_index?.[idx], 0).toFixed(1)),
        phase: sim.phase || PRECIP_PHASES.NONE,
        newSnowCm: sim.newSnowCm || 0
      });
    }
    if (hours.length < 2) return;

    this._scrubState = { hours, activeIdx: clamp(activeOffset, 0, hours.length - 1), onSelectOffset, onHoverOffset };

    if (echartsHost) {
      echartsHost.classList.remove('hidden');
      const ok = renderNeonHourlySpline(echartsHost, hours, {
        unit: this.unit,
        activeIdx: clamp(activeOffset, 0, hours.length - 1),
        onHoverIdx: (idx) => {
          const hr = hours[idx];
          if (hr && hud) {
            hud.textContent = `${hr.time.slice(11, 16)} • ${this.fmtTemp(hr.temp, 1)} (Hiss. ${this.fmtTemp(hr.apparent, 1)}) • Yağış %${hr.pop} • Rüzgar ${this.fmtSpeed(hr.wind)} • UV ${hr.uv}`;
          }
          onHoverOffset?.(hr?.off ?? activeOffset);
        },
        onClickIdx: (idx) => onSelectOffset?.(hours[idx]?.off ?? 0)
      });
      if (ok) {
        if (canvas) canvas.classList.add('hidden');
        resizeAllECharts();
        return;
      }
      echartsHost.classList.add('hidden');
    }
    if (canvas) canvas.classList.remove('hidden');

    const tempToHex = (t) => {
      if (t <= 2) return '#38bdf8';
      if (t <= 10) return '#34d399';
      if (t <= 19) return '#fbbf24';
      return '#f97316';
    };

    const tempToRgba = (t, alpha) => {
      if (t <= 2) return `rgba(56, 189, 248, ${alpha})`;
      if (t <= 10) return `rgba(52, 211, 153, ${alpha})`;
      if (t <= 19) return `rgba(251, 191, 36, ${alpha})`;
      return `rgba(249, 115, 22, ${alpha})`;
    };

    const drawSmoothSpline = (ctx, pts) => {
      if (pts.length < 2) return;
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
      }
    };

    const drawScrub = (scrubIdx) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(240, rect.width - 2);
      const h = 118;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const pad = { l: 14, r: 14, t: 18, b: 22 };
      const plotW = w - pad.l - pad.r;
      const plotH = h - pad.t - pad.b;

      const minT = Math.min(...hours.map((x) => x.temp)) - 1.5;
      const maxT = Math.max(...hours.map((x) => x.temp)) + 1.5;
      const xOf = (i) => pad.l + (i / (hours.length - 1)) * plotW;
      const yOfT = (t) => pad.t + plotH - ((t - minT) / Math.max(1, maxT - minT)) * plotH;
      const yOfPop = (p) => pad.t + plotH - (clamp(p, 0, 100) / 100) * (plotH * 0.70);

      // Precipitation probability smooth spline + translucent fill
      const popPts = hours.map((hr, i) => ({ x: xOf(i), y: yOfPop(hr.pop) }));
      ctx.save();
      ctx.beginPath();
      drawSmoothSpline(ctx, popPts);
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineTo(xOf(hours.length - 1), pad.t + plotH);
      ctx.lineTo(xOf(0), pad.t + plotH);
      ctx.closePath();
      const popGrad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
      popGrad.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
      popGrad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');
      ctx.fillStyle = popGrad;
      ctx.fill();
      ctx.restore();

      // Temperature smooth spline with thermal horizontal color gradient (blue -> emerald -> yellow -> orange)
      const strokeGrad = ctx.createLinearGradient(pad.l, 0, pad.l + plotW, 0);
      const fillHorizGrad = ctx.createLinearGradient(pad.l, 0, pad.l + plotW, 0);
      hours.forEach((hr, i) => {
        const stop = i / (hours.length - 1);
        strokeGrad.addColorStop(stop, tempToHex(hr.temp));
        fillHorizGrad.addColorStop(stop, tempToRgba(hr.temp, 0.30));
      });

      const tempPts = hours.map((hr, i) => ({ x: xOf(i), y: yOfT(hr.temp) }));
      ctx.beginPath();
      drawSmoothSpline(ctx, tempPts);
      ctx.strokeStyle = strokeGrad;
      ctx.lineWidth = 2.8;
      ctx.stroke();

      ctx.lineTo(xOf(hours.length - 1), pad.t + plotH);
      ctx.lineTo(xOf(0), pad.t + plotH);
      ctx.closePath();
      ctx.fillStyle = fillHorizGrad;
      ctx.fill();

      // Fade bottom smoothly into card glass
      const fadeV = ctx.createLinearGradient(0, pad.t + plotH * 0.45, 0, pad.t + plotH);
      fadeV.addColorStop(0, 'rgba(11, 18, 34, 0)');
      fadeV.addColorStop(1, 'rgba(11, 18, 34, 0.55)');
      ctx.fillStyle = fadeV;
      ctx.fillRect(pad.l, pad.t, plotW, plotH);

      // Vertical scrubbing crosshair + active nodes
      const sx = xOf(scrubIdx);
      const sy = yOfT(hours[scrubIdx].temp);
      const sp = yOfPop(hours[scrubIdx].pop);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, 4);
      ctx.lineTo(sx, pad.t + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(sx, sp, 3.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = tempToHex(hours[scrubIdx].temp);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
      hours.forEach((hr, i) => {
        if (i % 4 === 0 || i === hours.length - 1) {
          ctx.fillText(i === 0 ? 'Şimdi' : hr.time.slice(11, 16), clamp(xOf(i) - 12, 4, w - 34), h - 5);
        }
      });

      const cur = hours[scrubIdx];
      if (hud && cur) {
        const lbl = cur.off === 0 ? 'Şimdi' : cur.time.slice(11, 16);
        hud.textContent = `${lbl} • ${this.fmtTemp(cur.temp)} • Yağış %${Math.round(cur.pop)} • 💨 ${this.fmtSpeed(cur.wind)} • Nem %${cur.rh} • UV ${cur.uv}`;
      }
    };

    drawScrub(this._scrubState.activeIdx);

    if (!canvas.dataset.scrubBound) {
      canvas.dataset.scrubBound = '1';
      const handlePointer = (clientX, commit = false) => {
        const st = this._scrubState;
        if (!st || !st.hours.length) return;
        const r = canvas.getBoundingClientRect();
        const rel = clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
        const idx = clamp(Math.round(rel * (st.hours.length - 1)), 0, st.hours.length - 1);
        st.activeIdx = idx;
        drawScrub(idx);
        if (st.onHoverOffset) {
          st.onHoverOffset(st.hours[idx].off);
        }
        if (commit && st.onSelectOffset) {
          st.onSelectOffset(st.hours[idx].off);
        }
      };

      canvas.addEventListener('mousemove', (e) => handlePointer(e.clientX, false));
      canvas.addEventListener('click', (e) => handlePointer(e.clientX, true));
      canvas.addEventListener('mouseleave', () => {
        const st = this._scrubState;
        if (st?.onHoverOffset) st.onHoverOffset(activeOffset);
      });
      canvas.addEventListener('touchstart', (e) => {
        if (e.touches[0]) handlePointer(e.touches[0].clientX, false);
      }, { passive: true });
      canvas.addEventListener('touchmove', (e) => {
        if (e.touches[0]) handlePointer(e.touches[0].clientX, false);
      }, { passive: true });
      canvas.addEventListener('touchend', () => {
        const st = this._scrubState;
        if (st?.onSelectOffset && st.hours[st.activeIdx]) {
          st.onSelectOffset(st.hours[st.activeIdx].off);
        }
      });
    }
  }

  renderHourlyAndDailyStrips(analysis, activeOffset = 0, onSelectOffset = null, onHoverOffset = null) {
    this.renderNowcast60m(analysis, activeOffset);
    this.renderHourlyScrubCanvas(analysis, activeOffset, onSelectOffset, onHoverOffset);

    const hourlyWrap = document.getElementById('hourly-strip-wrap');
    if (hourlyWrap) {
      const cards = [];
      for (let off = 0; off < 24; off++) {
        const idx = analysis.nowIdx + off;
        if (idx >= analysis.ensemble.times.length) break;
        const t = analysis.ensemble.temperature_2m[idx];
        const p = analysis.ensemble.precipitation[idx];
        const w = analysis.ensemble.wind_speed_10m[idx];
        const wd = analysis.ensemble.wind_direction_10m[idx];
        const cloud = analysis.ensemble.cloud_cover[idx];
        const sw = analysis.ensemble.shortwave_radiation[idx];
        const cape = analysis.ensemble.cape[idx];
        const sim = analysis.simRows[idx] || {};
        const hrLabel = off === 0 ? 'Şimdi' : analysis.ensemble.times[idx].slice(11, 16);

        cards.push(`
          <button type="button" class="hour-card ${off === activeOffset ? 'active' : ''}" data-off="${off}">
            <span class="hc-time">${hrLabel}</span>
            ${getWeatherIconSVG(sim.phase, cloud, sw < 15, cape, 30)}
            <strong class="hc-temp">${this.fmtTemp(t, false)}°</strong>
            <small class="hc-precip">${sim.newSnowCm >= 0.1 ? `❄️ ${this.fmtDepth(sim.newSnowCm, false)}` : p >= 0.1 ? `💧 ${this.fmtPrecip(p, false)}` : '—'}</small>
            <small class="hc-wind"><span style="display:inline-block;transform:rotate(${Math.round(wd)}deg)">↓</span> ${this.fmtSpeed(w, false)}</small>
          </button>`);
      }
      hourlyWrap.innerHTML = cards.join('');
      if (onSelectOffset) {
        hourlyWrap.querySelectorAll('.hour-card').forEach((btn) => {
          btn.addEventListener('click', () => onSelectOffset(Number(btn.dataset.off)));
        });
      }
    }

    const dailyWrap = document.getElementById('daily-outlook-wrap');
    if (dailyWrap) {
      const days = new Map();
      const dayNames = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
      for (let i = analysis.nowIdx; i < Math.min(analysis.ensemble.times.length, analysis.nowIdx + 10 * 24); i++) {
        const key = analysis.ensemble.times[i].slice(0, 10);
        if (!days.has(key)) {
          days.set(key, {
            date: key,
            minT: Infinity,
            maxT: -Infinity,
            precipSum: 0,
            snowSum: 0,
            cloudSum: 0,
            rhSum: 0,
            popMax: 0,
            gustMax: 0,
            windMax: 0,
            uvMax: 0,
            capeMax: 0,
            count: 0,
            domPhase: PRECIP_PHASES.NONE
          });
        }
        const d = days.get(key);
        const t = analysis.ensemble.temperature_2m[i];
        d.minT = Math.min(d.minT, t);
        d.maxT = Math.max(d.maxT, t);
        d.precipSum += analysis.ensemble.precipitation[i];
        d.rhSum += analysis.ensemble.relative_humidity_2m[i];
        d.popMax = Math.max(d.popMax, safeNum(analysis.ensemble.precipProbPct?.[i], 0));
        d.gustMax = Math.max(d.gustMax, safeNum(analysis.ensemble.wind_gusts_10m?.[i], 0));
        d.windMax = Math.max(d.windMax, safeNum(analysis.ensemble.wind_speed_10m?.[i], 0));
        d.uvMax = Math.max(d.uvMax, safeNum(analysis.ensemble.uv_index?.[i], 0));
        const sim = analysis.simRows[i];
        if (sim) {
          d.snowSum += sim.newSnowCm;
          if (sim.precipMm > 0.2 && sim.phase !== PRECIP_PHASES.NONE) d.domPhase = sim.phase;
        }
        d.cloudSum += analysis.ensemble.cloud_cover[i];
        d.capeMax = Math.max(d.capeMax, analysis.ensemble.cape[i]);
        d.count++;
      }

      const dayList = Array.from(days.values()).slice(0, this.dailySpanDays || 7);
      const globalMin = Math.min(...dayList.map((d) => d.minT));
      const globalMax = Math.max(...dayList.map((d) => d.maxT));
      const span = Math.max(1, globalMax - globalMin);
      const curTemp = analysis.curSnap?.temperature_2m ?? dayList[0]?.minT ?? 0;

      dailyWrap.innerHTML = dayList
        .map((d, idx) => {
          const dt = new Date(d.date);
          const label = idx === 0 ? 'Bugün' : idx === 1 ? 'Yarın' : `${dayNames[dt.getDay()]} ${d.date.slice(8, 10)}`;
          const leftPct = ((d.minT - globalMin) / span) * 100;
          const widthPct = clamp(((d.maxT - d.minT) / span) * 100, 12, 100 - leftPct);
          const avgCloud = d.cloudSum / Math.max(1, d.count);
          const avgRh = Math.round(d.rhSum / Math.max(1, d.count));
          const precipProb = d.popMax > 0
            ? Math.round(d.popMax)
            : d.precipSum >= 0.2
            ? Math.round(clamp(25 + d.precipSum * 7 + (avgCloud - 40) * 0.35, 15, 95))
            : Math.round(clamp(avgCloud > 75 ? 15 : 0, 0, 20));
          const probLabel = precipProb >= 15
            ? `${d.snowSum >= 0.4 ? '❄️' : ''}%${precipProb}`
            : '—';
          const nowDotPct = clamp(((curTemp - globalMin) / span) * 100, leftPct, leftPct + widthPct);
          const nowDotHtml = idx === 0 ? `<span class="dr-now-dot" style="left:${nowDotPct.toFixed(1)}%"></span>` : '';
          const snowInfo = d.snowSum >= 0.1 ? ` / ${this.fmtDepth(d.snowSum)}` : '';

          return `
            <div class="daily-row" role="button" tabindex="0" aria-expanded="false" data-day-idx="${idx}">
              <span class="dr-day">${label}</span>
              ${getWeatherIconSVG(d.domPhase, avgCloud, false, d.capeMax, 28)}
              <span class="dr-precip">${probLabel}</span>
              <span class="dr-min">${this.fmtTemp(d.minT, false)}°</span>
              <div class="dr-bar-track"><div class="dr-bar-fill" style="left:${leftPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%"></div>${nowDotHtml}</div>
              <span class="dr-max">${this.fmtTemp(d.maxT, false)}°</span>
              <span class="dr-chevron" aria-hidden="true">▾</span>
            </div>
            <div class="daily-detail-drawer hidden" data-day-detail="${idx}">
              <div class="daily-detail-tile"><span>Yağış / Kar</span><strong>${this.fmtPrecip(d.precipSum)}${snowInfo}</strong></div>
              <div class="daily-detail-tile"><span>Maks. Rüzgar</span><strong>${this.fmtSpeed(d.windMax)} (H:${this.fmtSpeed(d.gustMax)})</strong></div>
              <div class="daily-detail-tile"><span>Ort. Nem &amp; Bulut</span><strong>%${avgRh} • %${Math.round(avgCloud)}</strong></div>
              <div class="daily-detail-tile"><span>UV Maks.</span><strong>${d.uvMax.toFixed(1)}${d.capeMax >= 250 ? ` • CAPE ${Math.round(d.capeMax)}` : ''}</strong></div>
            </div>`;
        })
        .join('');

      dailyWrap.querySelectorAll('.daily-row').forEach((row) => {
        const toggleDay = () => {
          const di = row.dataset.dayIdx;
          const drawer = dailyWrap.querySelector(`.daily-detail-drawer[data-day-detail="${di}"]`);
          if (!drawer) return;
          const opening = drawer.classList.contains('hidden');
          row.classList.toggle('expanded', opening);
          row.setAttribute('aria-expanded', opening ? 'true' : 'false');
          drawer.classList.toggle('hidden', !opening);
        };
        row.addEventListener('click', toggleDay);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleDay();
          }
        });
      });
    }
  }

  renderAtmosphereGauges(analysis, bundle) {
    const wrap = document.getElementById('atmos-gauges-wrap');
    if (!wrap) return;
    const idx = analysis.nowIdx;
    const cLow = Math.round(analysis.ensemble.cloud_cover_low[idx]);
    const cMid = Math.round(analysis.ensemble.cloud_cover_mid[idx]);
    const cHigh = Math.round(analysis.ensemble.cloud_cover_high[idx]);

    const aq = bundle.airQuality || {};
    const eaqi = Math.round(aq.european_aqi?.[idx] ?? 24);
    const pm25 = Number((aq.pm2_5?.[idx] ?? 10).toFixed(1));
    const pm10 = Number((aq.pm10?.[idx] ?? 18).toFixed(1));
    const o3 = Math.round(aq.ozone?.[idx] ?? 55);
    const no2 = Number((aq.nitrogen_dioxide?.[idx] ?? 14).toFixed(1));
    const aqiPos = clamp((eaqi / 110) * 100, 3, 97);
    const aqiWord = eaqi <= 25 ? 'İyi' : eaqi <= 50 ? 'Orta' : eaqi <= 75 ? 'Hassas' : 'Kötü';

    const aqiStatusChip = document.getElementById('aqi-status-chip');
    if (aqiStatusChip) {
      aqiStatusChip.textContent = `EAQI ${eaqi} • ${aqiWord}`;
    }

    const lclM = safeNum(analysis.sounding?.lclMeters, 1200);
    const freezingM = safeNum(analysis.sounding?.freezingLevelM, 1800);
    const elevM = safeNum(analysis.ensemble?.targetElevation, 0);
    const lclRelM = Math.max(120, lclM);
    const freezeRelKm = clamp((freezingM - elevM) / 1000, 0, 11.5);
    const lclY = clamp(98 - (lclRelM / 12000) * 86, 12, 94);
    const freezeY = clamp(98 - (freezeRelKm / 12) * 86, 12, 95);

    const makeStratifiedLayer = (yBase, pct, type) => {
      if (pct < 4) return '';
      const op = clamp((pct / 100) * 0.85, 0.08, 0.88).toFixed(2);
      if (type === 'high') {
        // Fibrous ice-crystal cirrus filaments
        return `
          <g opacity="${op}">
            <path d="M 44 ${yBase} Q 108 ${yBase - 5}, 182 ${yBase + 1} T 278 ${yBase - 3}" fill="none" stroke="#bae6fd" stroke-width="2.4" stroke-linecap="round"/>
            <path d="M 62 ${yBase + 5} Q 144 ${yBase + 1}, 212 ${yBase + 6} T 292 ${yBase + 2}" fill="none" stroke="#e0f2fe" stroke-width="1.5" stroke-linecap="round" opacity="0.72"/>
          </g>`;
      }
      if (type === 'mid') {
        // Layered altostratus deck with subtle relief
        return `
          <g opacity="${op}">
            <path d="M 44 ${yBase + 5} C 74 ${yBase - 4}, 122 ${yBase - 5}, 158 ${yBase + 1} C 194 ${yBase - 6}, 244 ${yBase - 4}, 288 ${yBase + 5} L 288 ${yBase + 9} L 44 ${yBase + 9} Z" fill="url(#midCloudGrad)"/>
          </g>`;
      }
      // Dense textured low stratocumulus / fog deck
      return `
        <g opacity="${op}">
          <path d="M 42 ${yBase + 6} C 64 ${yBase - 5}, 102 ${yBase - 6}, 128 ${yBase + 2} C 156 ${yBase - 7}, 202 ${yBase - 7}, 230 ${yBase + 1} C 254 ${yBase - 4}, 280 ${yBase - 2}, 292 ${yBase + 6} L 292 ${yBase + 11} L 42 ${yBase + 11} Z" fill="url(#lowCloudGrad)"/>
        </g>`;
    };

    const barRow = (label, valText, pct, color) => `
      <div class="gauge-row">
        <div class="gauge-meta"><span>${label}</span><strong>${valText}</strong></div>
        <div class="gauge-track"><div class="gauge-fill" style="width:${clamp(pct, 2, 100)}%;background:${color}"></div></div>
      </div>`;

    const uvVal = Number(safeNum(analysis.ensemble.uv_index?.[idx], 1).toFixed(1));
    const uvPos = clamp((uvVal / 11) * 100, 3, 97);
    const uvWord = uvVal >= 8 ? 'Çok Yüksek' : uvVal >= 6 ? 'Yüksek' : uvVal >= 3 ? 'Orta' : 'Düşük';

    const makeRadialArc = (label, valueText, subText, pct, gradId, c1, c2) => {
      const r = 28;
      const circ = Math.PI * r;
      const dash = (clamp(pct, 2, 100) / 100) * circ;
      return `
        <div class="radial-gauge-tile">
          <svg width="84" height="52" viewBox="0 0 84 52">
            <defs>
              <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="${c1}"/>
                <stop offset="100%" stop-color="${c2}"/>
              </linearGradient>
            </defs>
            <path d="M 14 44 A 28 28 0 0 1 70 44" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="6.5" stroke-linecap="round"/>
            <path d="M 14 44 A 28 28 0 0 1 70 44" fill="none" stroke="url(#${gradId})" stroke-width="6.5" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"/>
            <text x="42" y="39" text-anchor="middle" fill="#ffffff" font-size="13" font-weight="700">${valueText}</text>
          </svg>
          <span class="radial-gauge-label">${label} • ${subText}</span>
        </div>`;
    };

    wrap.innerHTML = `
      <div class="radial-gauges-row">
        ${makeRadialArc('UV', uvVal, uvWord, uvPos, 'uvArcG', '#38bdf8', '#f97316')}
        ${makeRadialArc('EAQI', eaqi, aqiWord, aqiPos, 'aqiArcG', '#34d399', '#fb7185')}
      </div>
      <div>
        <div class="aqi-pills">
          <span class="aqi-chip">PM2.5: <b>${pm25}</b></span>
          <span class="aqi-chip">PM10: <b>${pm10}</b></span>
          <span class="aqi-chip">O₃: <b>${o3}</b></span>
          <span class="aqi-chip">NO₂: <b>${no2}</b></span>
        </div>
      </div>
      <div class="cloud-section-box">
        <svg viewBox="0 0 320 110" width="100%" height="104" aria-label="0-12 km Atmosferik Bulut ve Donma Profili">
          <defs>
            <linearGradient id="atmColBg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="rgba(14, 165, 233, 0.14)"/>
              <stop offset="100%" stop-color="rgba(15, 23, 42, 0.36)"/>
            </linearGradient>
            <linearGradient id="midCloudGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#bae6fd" stop-opacity="0.88"/>
              <stop offset="100%" stop-color="#60a5fa" stop-opacity="0.45"/>
            </linearGradient>
            <linearGradient id="lowCloudGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#e2e8f0" stop-opacity="0.92"/>
              <stop offset="100%" stop-color="#64748b" stop-opacity="0.62"/>
            </linearGradient>
          </defs>
          <rect x="34" y="8" width="276" height="90" rx="8" fill="url(#atmColBg)" stroke="rgba(255,255,255,0.08)"/>
          <line x1="34" y1="16" x2="310" y2="16" stroke="rgba(255,255,255,0.10)" stroke-dasharray="3 3"/>
          <line x1="34" y1="54" x2="310" y2="54" stroke="rgba(255,255,255,0.10)" stroke-dasharray="3 3"/>
          <line x1="34" y1="82" x2="310" y2="82" stroke="rgba(255,255,255,0.10)" stroke-dasharray="3 3"/>
          <line x1="34" y1="98" x2="310" y2="98" stroke="rgba(255,255,255,0.24)"/>
          <text x="3" y="19" fill="rgba(255,255,255,0.52)" font-size="8.5">12km</text>
          <text x="3" y="57" fill="rgba(255,255,255,0.52)" font-size="8.5">6km</text>
          <text x="3" y="85" fill="rgba(255,255,255,0.52)" font-size="8.5">2km</text>
          <text x="3" y="100" fill="rgba(255,255,255,0.45)" font-size="8.5">0km</text>
          ${makeStratifiedLayer(22, cHigh, 'high')}
          ${makeStratifiedLayer(50, cMid, 'mid')}
          ${makeStratifiedLayer(80, cLow, 'low')}
          <line x1="34" y1="${freezeY.toFixed(1)}" x2="310" y2="${freezeY.toFixed(1)}" stroke="#fbbf24" stroke-width="1" stroke-dasharray="4 3" opacity="0.85"/>
          <text x="40" y="${Math.max(15, freezeY - 3).toFixed(1)}" fill="#fde68a" font-size="7.8" font-weight="600">0°C İzotermi (${Math.round(freezingM)}m)</text>
          <line x1="34" y1="${lclY.toFixed(1)}" x2="310" y2="${lclY.toFixed(1)}" stroke="#38bdf8" stroke-width="1" stroke-dasharray="2 3" opacity="0.85"/>
          <text x="236" y="${Math.max(15, lclY - 3).toFixed(1)}" fill="#7dd3fc" font-size="7.8" font-weight="600">LCL ${Math.round(lclM)}m</text>
        </svg>
      </div>
      <div>
        ${barRow('Yüksek Bulut (>6 km)', `%${cHigh}`, cHigh, '#7dd3fc')}
        ${barRow('Orta Bulut (2–6 km)', `%${cMid}`, cMid, '#38bdf8')}
        ${barRow('Alçak Bulut (<2 km)', `%${cLow}`, cLow, '#818cf8')}
      </div>
    `;
  }

  renderSnowAndBriefing(analysis) {
    const s = analysis.summary;
    const isExp = this.experienceMode === 'expert';
    const snowKicker = document.getElementById('snow-card-kicker');
    const snowSubmeta = document.getElementById('snow-card-submeta');
    if (snowKicker) snowKicker.textContent = isExp ? '❄️ KAR FİZİĞİ, NAKAYA KRİSTALİ & GİZLİ BUZLANMA' : '❄️ KAR & YOL BUZLANMA DURUMU';
    if (snowSubmeta) snowSubmeta.textContent = isExp ? 'Stull Tw • P10/P50/P90 • Albedo Ayazı' : 'Kar ve gizli buzlanma özeti';

    document.getElementById('snow-window-text').textContent = s.windowText;
    document.getElementById('snow-peak-interval').textContent = s.peakIntervalText;
    document.getElementById('snow-range-val').textContent = isExp
      ? `P10/P50/P90: ${this.fmtDepth(analysis.probabilistic?.summary48h?.p10TotalSnowCm ?? s.minSnowCm, false)} / ${this.fmtDepth(analysis.probabilistic?.summary48h?.p50TotalSnowCm ?? s.expectedSnowCm, false)} / ${this.fmtDepth(analysis.probabilistic?.summary48h?.p90TotalSnowCm ?? s.maxSnowCm)}`
      : `Beklenen 48s Kar: ${this.fmtDepth(s.expectedSnowCm)}`;
    document.getElementById('snow-net-depth').textContent = isExp
      ? `Maks. Örtü: ${this.fmtDepth(s.peakNetDepthCm)} • SLR: ${analysis.curSim.slr}:1 (Roebber ${analysis.curSim.roebberDensityKgM3 ?? 100} kg/m³)`
      : `Tahmini Maks. Örtü: ${this.fmtDepth(s.peakNetDepthCm)}`;
    document.getElementById('snow-black-ice').textContent = s.blackIcePeak
      ? `${s.blackIcePeak.label} (%${s.blackIcePeak.riskScore} • Asfalt ${this.fmtTemp(s.blackIcePeak.roadSurfaceTemp)})`
      : '48 saatte kritik gizli buzlanma yok';
    document.getElementById('snow-albedo-frost').textContent = isExp
      ? (s.hardestFrost
          ? s.hardestFrost.frostWarning || `${s.hardestFrost.label}: ${s.hardestFrost.coolingDeltaC}°C • Vadi Göllenme: ${analysis.valleyColdPooling?.peakDelta48hC ?? 0}°C`
          : `Sert radyatif ayaz yok • Vadi Göllenme: ${analysis.valleyColdPooling?.peakDelta48hC ?? 0}°C`)
      : (s.hardestFrost ? 'Açık gecede don / kırağı riski var' : 'Ciddi gece donu beklenmiyor');

    const crystalEl = document.getElementById('snow-crystal-type');
    const crystalViz = document.getElementById('snow-crystal-visual');
    const cm = s.dominantCrystal || analysis.curSim?.crystalMorphology;
    if (crystalEl) {
      crystalEl.textContent = cm
        ? (isExp ? `${cm.type} • ${cm.densityKgM3} kg/m³` : cm.type)
        : '--';
    }
    if (crystalViz) {
      crystalViz.innerHTML = getCrystalSVG(cm?.type || 'Dendrit', 34);
    }

    const probEl = document.getElementById('snow-prob-p10-p90');
    if (probEl && cm) {
      probEl.textContent = isExp ? `Yüzey Tutunma Katsayısı: ${cm.stickingCoeff}` : `Kar Kalitesi: ${cm.stickingCoeff >= 0.7 ? 'Kuru & Kabarık' : 'Yoğun / Islak'}`;
    }

    document.getElementById('transport-risk-score').textContent = `%${s.transportRiskPct}`;
    document.getElementById('transport-risk-label').textContent = s.transportLabel;

    const subGrid = document.getElementById('transport-subrisk-grid');
    if (subGrid) {
      const idxNow = analysis.nowIdx;
      const curSim = analysis.curSim || {};
      const curSnap = analysis.curSnap || {};
      const iceRisk = Math.round(safeNum(s.blackIcePeak?.riskScore ?? curSim.blackIce?.riskScore, 0));
      const visKm = safeNum(curSnap.visibility, 15000) / 1000;
      const visRisk = Math.round(clamp((3.5 - visKm) * 28, 0, 100));
      const windGust = safeNum(curSnap.wind_gusts_10m, 15);
      const windRisk = Math.round(clamp((windGust - 20) * 1.4, 0, 100));
      const precipRisk = Math.round(clamp(safeNum(curSnap.precipitation, 0) * 14 + s.expectedSnowCm * 4, 0, 100));
      const riskCol = (v) => (v >= 65 ? '#fb7185' : v >= 35 ? '#fbbf24' : '#34d399');

      subGrid.innerHTML = `
        <div class="subrisk-pill"><span>Buzlanma</span><strong style="color:${riskCol(iceRisk)}">%${iceRisk}</strong></div>
        <div class="subrisk-pill"><span>Görüş</span><strong style="color:${riskCol(visRisk)}">${visKm.toFixed(1)} km</strong></div>
        <div class="subrisk-pill"><span>Rüzgar</span><strong style="color:${riskCol(windRisk)}">${Math.round(windGust)} km/s</strong></div>
        <div class="subrisk-pill"><span>Yağış</span><strong style="color:${riskCol(precipRisk)}">%${precipRisk}</strong></div>
      `;
    }

    const ringEl = document.getElementById('transport-risk-ring');
    if (ringEl) {
      const circ = 289.03;
      ringEl.style.strokeDashoffset = String(circ * (1 - clamp(s.transportRiskPct, 0, 100) / 100));
      ringEl.style.stroke = s.transportRiskPct >= 70 ? '#fb7185' : s.transportRiskPct >= 40 ? '#fbbf24' : '#34d399';
    }

    const riskEl = document.getElementById('transport-risk-bar');
    if (riskEl) {
      riskEl.style.width = `${s.transportRiskPct}%`;
      riskEl.className = `risk-fill ${s.transportRiskPct >= 70 ? 'risk-high' : s.transportRiskPct >= 40 ? 'risk-med' : 'risk-low'}`;
    }

    const anomWrap = document.getElementById('anomaly-badges');
    if (analysis.anomalies.length === 0) {
      anomWrap.innerHTML = `<span class="badge-alert ok">Kritik Sinoptik Anomali Tespit Edilmedi</span>`;
    } else {
      anomWrap.innerHTML = analysis.anomalies
        .map((a) => `<div class="badge-alert ${a.level}"><strong>${a.title}:</strong> ${a.detail}</div>`)
        .join('');
    }

    const chiefEl = document.getElementById('chief-briefing-text');
    if (chiefEl) chiefEl.textContent = analysis.briefingText;
  }

  renderSavedCitiesCards(cityCards, activeName, onSelectCity, onRemoveCity) {
    const grid = document.getElementById('saved-cities-grid');
    if (!grid) return;
    if (!cityCards || cityCards.length === 0) {
      grid.innerHTML = `<p class="card-sub-meta">Kayıtlı şehir verileri hazırlanıyor...</p>`;
      return;
    }

    grid.innerHTML = cityCards
      .map((c, idx) => {
        const isNight = c.sunAltDeg < 0;
        const bgGrad = isNight
          ? 'linear-gradient(135deg, rgba(16, 26, 56, 0.92), rgba(28, 44, 84, 0.85))'
          : c.cloudPct >= 70
          ? 'linear-gradient(135deg, rgba(46, 62, 88, 0.9), rgba(68, 86, 114, 0.85))'
          : 'linear-gradient(135deg, rgba(24, 94, 168, 0.88), rgba(56, 138, 210, 0.82))';
        return `
        <div class="city-sky-card ${c.name === activeName ? 'active' : ''}" data-idx="${idx}" style="background:${bgGrad}">
          <div class="city-card-left">
            <h4>${c.name}</h4>
            <small>${Math.round(c.elevation)} m • ${c.phase}</small>
            <small>${c.timeLabel}</small>
          </div>
          <div class="city-card-right" style="display:flex;align-items:center;gap:10px;">
            ${getWeatherIconSVG(c.phase, c.cloudPct, isNight, 0, 28)}
            <div>
              <div class="city-card-temp">${this.fmtTemp(c.tempC, false)}°</div>
              <div class="city-card-hl">Y:${this.fmtTemp(c.hiC, false)}° D:${this.fmtTemp(c.loC, false)}°</div>
            </div>
          </div>
        </div>`;
      })
      .join('');

    grid.querySelectorAll('.city-sky-card').forEach((card) => {
      card.addEventListener('click', () => {
        const c = cityCards[Number(card.dataset.idx)];
        if (c && onSelectCity) onSelectCity(c);
      });
    });
  }

  renderSectorTelemetry(analysis) {
    const sec = analysis.sector;
    const grid = document.getElementById('sector-cards-grid');
    let cards = [];

    const isExp = this.experienceMode === 'expert';
    if (this.sectorMode === 'aviation') {
      const conv = analysis.sounding.convective || {};
      cards = [
        { title: 'Drone & Uçuş Güvenliği', val: sec.aviation.droneStatus, sub: isExp ? `0–6 km Shear: ${conv.bulkShear0_6kmKmh ?? 0} km/sa (${conv.bulkShear0_6kmMs ?? 0} m/s)` : `Rüzgar ve görüş durumu` },
        { title: '120m / 80m Rüzgar', val: `${this.fmtSpeed(sec.aviation.wind120m)} / ${this.fmtSpeed(sec.aviation.wind80m)}`, sub: isExp ? `10–120m Kesme: ${this.fmtSpeed(sec.aviation.windShear10_120)} • 0–1.5km: ${conv.shear0_15kmKmh ?? 0} km/sa` : 'Yüksek katman rüzgar hızı' },
        { title: 'Bulut Tabanı & Görüş', val: `${this.fmtElev(sec.aviation.lclMeters)}`, sub: isExp ? `Görüş: ${sec.aviation.visibilityKm} km • CAPE/CIN: ${conv.cape ?? 0}/${conv.cin ?? 0}` : `Görüş Mesafesi: ${sec.aviation.visibilityKm} km` },
        { title: 'Buzlanma Riski', val: sec.aviation.icingRisk, sub: `0°C Donma Sınırı: ${this.fmtElev(analysis.sounding.freezingLevelM)}` }
      ];
    } else if (this.sectorMode === 'astro') {
      cards = [
        { title: 'Astrofotoğrafçılık Skoru', val: `${sec.astro.astroScore} / 100`, sub: `Bulut Açıklığı: %${sec.astro.clearSkyScore}` },
        { title: 'Atmosferik Seeing', val: `${sec.astro.seeingScore} / 100`, sub: `500 hPa Jet Akımı: ${this.fmtSpeed(analysis.curSnap.wind_speed_500hPa)}` },
        { title: 'Lens Çiy / Yoğuşma Riski', val: sec.astro.lensDewRisk, sub: `T - Td Marjı: ${sec.astro.dewMargin}°C` },
        { title: 'Katmanlı Bulut & Ay', val: `Alçak/Orta/Yüksek: ${sec.astro.cloudLayers}`, sub: `Ay Aydınlanması: %${sec.astro.moonIllumPct} (${analysis.celestial.moonPhaseName})` }
      ];
    } else if (this.sectorMode === 'agri') {
      cards = [
        { title: 'Radyasyon Donu Riski', val: sec.agri.radFrostRisk, sub: isExp ? `Kar-Albedo Etkisi: ${analysis.curSim.albedoFrost?.coolingDeltaC ?? 0}°C` : 'Gece yüzey soğuma durumu' },
        { title: 'Toprak Nemi (0–1 cm)', val: `%${sec.agri.soilMoisturePct}`, sub: `Hacimsel: ${sec.agri.soilMoistureM3} m³/m³` },
        { title: 'Enerji Yükü (HDD / CDD)', val: `HDD ${sec.agri.hdd} / CDD ${sec.agri.cdd}`, sub: 'Baz 18°C Isıtma / 22°C Soğutma' },
        { title: 'Buharlaşma Potansiyeli', val: `${sec.agri.evapPotential} mm/gün`, sub: `Kısa Dalga Radyasyon: ${Math.round(analysis.curSnap.shortwave_radiation)} W/m²` }
      ];
    } else if (!isExp) {
      cards = [
        { title: 'Atmosfer Kararlılığı', val: analysis.sounding.stabilityLabel.split('(')[0].trim(), sub: `Donma Sınırı: ${this.fmtElev(analysis.sounding.freezingLevelM)}` },
        { title: 'Yağış Tipi & Yoğunluk', val: analysis.curSim.phase, sub: `Yağış Olasılığı: %${Math.round(analysis.ensemble.precipProbPct?.[analysis.nowIdx] ?? 0)}` },
        { title: 'Rakım Sıcaklık Değişimi', val: `${analysis.ensemble.lapseOffsetC >= 0 ? '+' : ''}${analysis.ensemble.lapseOffsetC}°C`, sub: `Grid ${this.fmtElev(analysis.ensemble.gridElevation)} → Hedef ${this.fmtElev(analysis.ensemble.targetElevation)}` },
        { title: 'Model Uzlaşısı', val: `%${analysis.avgAgreement}`, sub: `Grid: ECMWF ~9 km / ICON ~7 km` }
      ];
    } else {
      const conv = analysis.sounding.convective || {};
      cards = [
        { title: 'Dikey Kararlılık & 0–6 km Shear', val: analysis.sounding.stabilityLabel.split('(')[0].trim(), sub: `1000–850 Lapse: ${analysis.sounding.dynamicLapse1000_850}°C/km • Shear: ${conv.bulkShear0_6kmKmh ?? 0} km/sa` },
        { title: 'Bourgouin Faz Enerjisi (PA/NA)', val: `${analysis.curSim.bourgouinPA ?? 0} / ${analysis.curSim.bourgouinNA ?? 0} J/kg`, sub: `0°C İzoterm: ${this.fmtElev(analysis.sounding.freezingLevelM)} • CIN: ${conv.cin ?? 0} J/kg` },
        { title: 'Dinamik Topografik Düzeltme', val: `${analysis.ensemble.lapseOffsetC >= 0 ? '+' : ''}${analysis.ensemble.lapseOffsetC}°C`, sub: `Grid ${this.fmtElev(analysis.ensemble.gridElevation)} → Hedef ${this.fmtElev(analysis.ensemble.targetElevation)} (${analysis.sounding.effectiveLapseCPerKm}°C/km)` },
        { title: 'NWP İç Tutarlılık & Uzlaşı', val: `Sapma ${analysis.verification.ensemble.rmseTempC}°C • %${analysis.avgAgreement}`, sub: `Run ${analysis.nwpRunCycle} • Inverse-RMSE Uzlaşı Ağırlığı` }
      ];
    }

    grid.innerHTML = cards
      .map(
        (c) => `
      <div class="sector-card">
        <span class="sector-title">${c.title}</span>
        <strong class="sector-val">${c.val}</strong>
        <small class="sector-sub">${c.sub}</small>
      </div>`
      )
      .join('');
  }

  renderVerticalSounding(analysis) {
    const canvas = document.getElementById('sounding-canvas');
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = this.soundingMode === 'skewt' ? 285 : 250;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const badge = document.getElementById('sounding-status-badge');
    if (badge) {
      badge.textContent = analysis.sounding.stabilityLabel;
      badge.style.color = analysis.sounding.stabilityColor;
    }

    if (this.soundingMode === 'skewt' && analysis.sounding.skewTProfile?.length) {
      this._renderSkewTLogP(canvas, ctx, w, h, analysis);
      return;
    }

    const layers = analysis.sounding.layers;
    const pad = { l: 74, r: 58, t: 22, b: 28 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const temps = layers.map((l) => l.tempC);
    const minT = Math.min(-35, Math.floor(Math.min(...temps) - 5));
    const maxT = Math.max(15, Math.ceil(Math.max(...temps) + 5));
    const xOfT = (t) => pad.l + ((t - minT) / Math.max(1, maxT - minT)) * plotW;
    const yOfIdx = (idx) => pad.t + plotH - (idx / (layers.length - 1)) * plotH;

    if (minT < 0 && maxT > 0) {
      const x0 = xOfT(0);
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, pad.t);
      ctx.lineTo(x0, pad.t + plotH);
      ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.font = '10px Inter, sans-serif';
      ctx.fillText('0°C İzotermi', x0 + 4, pad.t + 10);
      ctx.restore();
    }

    layers.forEach((l, idx) => {
      const y = yOfIdx(idx);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + plotW, y);
      ctx.stroke();

      ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
      ctx.fillRect(pad.l, y - 6, (l.rh / 100) * (plotW * 0.35), 12);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillText(l.pressure, 6, y + 3);
      ctx.fillStyle = '#64748b';
      ctx.font = '9px Inter, sans-serif';
      ctx.fillText(`${l.altitudeM}m`, 6, y + 13);

      ctx.fillStyle = '#93c5fd';
      ctx.font = '10px Inter, sans-serif';
      ctx.fillText(`${Math.round(l.windKmh)} km/sa`, pad.l + plotW + 6, y + 3);
    });

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    layers.forEach((l, idx) => {
      const x = xOfT(l.tempC);
      const y = yOfIdx(idx);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    layers.forEach((l, idx) => {
      const x = xOfT(l.tempC);
      const y = yOfIdx(idx);
      ctx.fillStyle = l.tempC <= 0 ? '#38bdf8' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(x, y, 4.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillText(`${l.tempC}°`, x + 7, y - 4);
    });

    this._bindChartTooltip(canvas, layers, (l) =>
      `<strong>${l.level} (${l.altitudeM} m)</strong><br/>Sıcaklık: ${this.fmtTemp(l.tempC)} • Çiy: ${this.fmtTemp(l.dewPointC ?? l.tempC)}<br/>Nem: %${l.rh} • Rüzgar: ${this.fmtSpeed(l.windKmh)}`,
      'y'
    );
  }

  _renderSkewTLogP(canvas, ctx, w, h, analysis) {
    const s = analysis.sounding;
    const profile = s.skewTProfile;
    const pad = { l: 54, r: 54, t: 18, b: 26 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const pBot = 1020;
    const pTop = 460;
    const minT = -42;
    const maxT = 30;
    const skewFactor = 0.58;

    const yOfP = (p) => pad.t + safeDiv(Math.log(clamp(p, pTop, pBot) / pTop), Math.log(pBot / pTop), 0.5) * plotH;
    const xOfSkew = (t, p) => {
      const y = yOfP(p);
      const skewPx = (pad.t + plotH - y) * skewFactor;
      return pad.l + ((t - minT) / Math.max(1, maxT - minT)) * plotW * 0.72 + skewPx * 0.65;
    };

    // Plot border
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, plotW, plotH);

    // Horizontal Isobars (1000, 850, 700, 500 hPa)
    [1000, 850, 700, 500].forEach((p) => {
      const y = yOfP(p);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + plotW, y);
      ctx.stroke();

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillText(`${p} hPa`, 4, y + 3);
    });

    // Clip interior for skewed isotherms, dry adiabats, CAPE shading, T & Td curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, plotW, plotH);
    ctx.clip();

    // 45° right-tilted skewed isotherms (-50°C to +30°C)
    for (let t = -50; t <= 30; t += 10) {
      const isZero = t === 0;
      ctx.strokeStyle = isZero ? 'rgba(56, 189, 248, 0.78)' : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = isZero ? 1.5 : 1;
      ctx.setLineDash(isZero ? [5, 3] : []);
      ctx.beginPath();
      ctx.moveTo(xOfSkew(t, pBot), yOfP(pBot));
      ctx.lineTo(xOfSkew(t, pTop), yOfP(pTop));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Dry Adiabats (theta = -10..40°C)
    [-10, 0, 10, 20, 30, 40].forEach((thetaC) => {
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.12)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      for (let p = pBot; p >= pTop; p -= 40) {
        const tDry = (thetaC + 273.15) * Math.pow(p / 1000, 0.286) - 273.15;
        const x = xOfSkew(tDry, p);
        const y = yOfP(p);
        if (p === pBot) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    });

    // CAPE positive buoyancy shaded area (where parcelTempC > tempC)
    let hasPositiveCape = false;
    for (let i = 0; i < profile.length - 1; i++) {
      const a = profile[i];
      const b = profile[i + 1];
      if (a.parcelTempC > a.tempC || b.parcelTempC > b.tempC) {
        hasPositiveCape = true;
        ctx.fillStyle = 'rgba(244, 63, 94, 0.24)';
        ctx.beginPath();
        ctx.moveTo(xOfSkew(a.tempC, a.pressureHpa), yOfP(a.pressureHpa));
        ctx.lineTo(xOfSkew(b.tempC, b.pressureHpa), yOfP(b.pressureHpa));
        ctx.lineTo(xOfSkew(Math.max(b.tempC, b.parcelTempC), b.pressureHpa), yOfP(b.pressureHpa));
        ctx.lineTo(xOfSkew(Math.max(a.tempC, a.parcelTempC), a.pressureHpa), yOfP(a.pressureHpa));
        ctx.closePath();
        ctx.fill();
      }
    }

    // Parcel trajectory curve
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    profile.forEach((pt, idx) => {
      const x = xOfSkew(pt.parcelTempC, pt.pressureHpa);
      const y = yOfP(pt.pressureHpa);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Dew Point Td curve (Emerald)
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    profile.forEach((pt, idx) => {
      const x = xOfSkew(pt.dewPointC, pt.pressureHpa);
      const y = yOfP(pt.pressureHpa);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Environmental T curve (Amber)
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.7;
    ctx.beginPath();
    profile.forEach((pt, idx) => {
      const x = xOfSkew(pt.tempC, pt.pressureHpa);
      const y = yOfP(pt.pressureHpa);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // LCL Cloud Base marker
    if (s.lclPressureHpa >= pTop && s.lclPressureHpa <= pBot) {
      const yLcl = yOfP(s.lclPressureHpa);
      const xLcl = xOfSkew(s.lclTempC, s.lclPressureHpa);
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.75)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.l, yLcl);
      ctx.lineTo(pad.l + plotW, yLcl);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(xLcl, yLcl, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '700 10px Inter, sans-serif';
      ctx.fillText(`LCL ${s.lclMeters}m`, clamp(xLcl + 7, pad.l + 4, pad.l + plotW - 68), Math.max(pad.t + 12, yLcl - 4));
    }

    // Points & labels
    profile.forEach((pt) => {
      const xt = xOfSkew(pt.tempC, pt.pressureHpa);
      const xd = xOfSkew(pt.dewPointC, pt.pressureHpa);
      const y = yOfP(pt.pressureHpa);
      ctx.fillStyle = pt.tempC <= 0 ? '#38bdf8' : '#fbbf24';
      ctx.beginPath();
      ctx.arc(xt, y, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(xd, y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.restore();

    // Right axis wind speeds + Bottom isotherm labels + Legend
    [1000, 850, 700, 500].forEach((p) => {
      const match = profile.reduce((best, cur) => (Math.abs(cur.pressureHpa - p) < Math.abs(best.pressureHpa - p) ? cur : best), profile[0]);
      ctx.fillStyle = '#93c5fd';
      ctx.font = '10px Inter, sans-serif';
      ctx.fillText(`${Math.round(match.windKmh)} km/s`, pad.l + plotW + 5, yOfP(p) + 3);
    });

    ctx.fillStyle = '#94a3b8';
    ctx.font = '9.5px Inter, sans-serif';
    [-30, -20, -10, 0, 10, 20].forEach((t) => {
      const x = xOfSkew(t, pBot);
      if (x >= pad.l && x <= pad.l + plotW - 12) {
        ctx.fillStyle = t === 0 ? '#38bdf8' : '#94a3b8';
        ctx.fillText(`${t}°`, x - 6, h - 8);
      }
    });

    ctx.fillStyle = '#fbbf24';
    ctx.font = '600 10px Inter, sans-serif';
    ctx.fillText('— T', pad.l + 6, pad.t + 13);
    ctx.fillStyle = '#34d399';
    ctx.fillText('— Td', pad.l + 36, pad.t + 13);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('-- 0°C', pad.l + 70, pad.t + 13);
    if (hasPositiveCape || s.cape > 0) {
      ctx.fillStyle = '#fda4af';
      ctx.fillText(`CAPE ${Math.round(s.cape)} J/kg`, pad.l + 110, pad.t + 13);
    }

    // Build 25-step dense vertical interpolation for smooth mouseover tooltip
    const denseSamples = [];
    for (let k = 0; k <= 24; k++) {
      const pTarget = pBot - (k / 24) * (pBot - pTop);
      let lo = profile[0];
      let hi = profile[profile.length - 1];
      for (let j = 0; j < profile.length - 1; j++) {
        if (pTarget <= profile[j].pressureHpa && pTarget >= profile[j + 1].pressureHpa) {
          lo = profile[j];
          hi = profile[j + 1];
          break;
        }
      }
      const f = clamp(safeDiv(lo.pressureHpa - pTarget, Math.max(1, lo.pressureHpa - hi.pressureHpa), 0), 0, 1);
      denseSamples.push({
        pressureHpa: Math.round(pTarget),
        altitudeM: Math.round(lo.altitudeM + (hi.altitudeM - lo.altitudeM) * f),
        tempC: Number((lo.tempC + (hi.tempC - lo.tempC) * f).toFixed(1)),
        dewPointC: Number((lo.dewPointC + (hi.dewPointC - lo.dewPointC) * f).toFixed(1)),
        rh: Math.round(lo.rh + (hi.rh - lo.rh) * f),
        windKmh: Number((lo.windKmh + (hi.windKmh - lo.windKmh) * f).toFixed(1))
      });
    }

    this._bindChartTooltip(
      canvas,
      denseSamples,
      (pt) =>
        `<strong>${pt.pressureHpa} hPa (~${this.fmtElev(pt.altitudeM)})</strong><br/>Sıcaklık (T): ${this.fmtTemp(pt.tempC)}<br/>Çiy Noktası (Td): ${this.fmtTemp(pt.dewPointC)}<br/>Nem: %${pt.rh} • Rüzgar: ${this.fmtSpeed(pt.windKmh)}`,
      'y'
    );
  }

  renderSnowAndPrecipChart(analysis) {
    const canvas = document.getElementById('snow-chart-canvas');
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 230;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const slice = analysis.simRows.slice(analysis.nowIdx, analysis.nowIdx + 48);
    if (slice.length === 0) return;
    const probSlice = analysis.probabilistic?.hourly?.slice(analysis.nowIdx, analysis.nowIdx + 48) || [];

    const pad = { l: 42, r: 42, t: 18, b: 28 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const maxSnow = Math.max(
      5,
      ...slice.map((r) => r.netSnowDepthCm),
      ...probSlice.map((p) => p.netSnowP90Cm || 0)
    );
    const maxPrecip = Math.max(2, ...slice.map((r) => r.precipMm));

    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    for (let g = 0; g <= 4; g++) {
      const y = pad.t + (g / 4) * plotH;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + plotW, y);
      ctx.stroke();
    }

    const barW = Math.max(2, plotW / slice.length - 1.5);
    slice.forEach((r, i) => {
      const x = pad.l + (i / slice.length) * plotW;
      const ph = (r.precipMm / maxPrecip) * plotH;
      ctx.fillStyle = r.snowFraction >= 0.5 ? 'rgba(56, 189, 248, 0.72)' : 'rgba(16, 185, 129, 0.72)';
      ctx.fillRect(x, pad.t + plotH - ph, barW, ph);

      if (i % 8 === 0) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '10px Inter, sans-serif';
        ctx.fillText(r.time.slice(11, 16), x, h - 8);
      }
    });

    // P10 - P90 shaded probabilistic snow envelope
    if (probSlice.length === slice.length) {
      ctx.beginPath();
      probSlice.forEach((p, i) => {
        const x = pad.l + ((i + 0.5) / slice.length) * plotW;
        const y = pad.t + plotH - (p.netSnowP90Cm / maxSnow) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = probSlice.length - 1; i >= 0; i--) {
        const x = pad.l + ((i + 0.5) / slice.length) * plotW;
        const y = pad.t + plotH - (probSlice[i].netSnowP10Cm / maxSnow) * plotH;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(167, 139, 250, 0.16)';
      ctx.fill();

      // P90 extreme curve (dashed violet/rose)
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.8)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      probSlice.forEach((p, i) => {
        const x = pad.l + ((i + 0.5) / slice.length) * plotW;
        const y = pad.t + plotH - (p.netSnowP90Cm / maxSnow) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // P10 optimistic curve (dotted sky)
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      probSlice.forEach((p, i) => {
        const x = pad.l + ((i + 0.5) / slice.length) * plotW;
        const y = pad.t + plotH - (p.netSnowP10Cm / maxSnow) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // P50 expected net snow depth
    ctx.beginPath();
    slice.forEach((r, i) => {
      const x = pad.l + ((i + 0.5) / slice.length) * plotW;
      const y = pad.t + plotH - (r.netSnowDepthCm / maxSnow) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.lineTo(pad.l + plotW, pad.t + plotH);
    ctx.lineTo(pad.l, pad.t + plotH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
    grad.addColorStop(0, 'rgba(224, 242, 254, 0.25)');
    grad.addColorStop(1, 'rgba(224, 242, 254, 0.02)');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.fillStyle = '#e0f2fe';
    ctx.font = '10px Inter, sans-serif';
    ctx.fillText(`${this.fmtDepth(maxSnow)}`, 4, pad.t + 8);
    ctx.fillStyle = '#34d399';
    ctx.fillText(`${this.fmtPrecip(maxPrecip)}`, w - 40, pad.t + 8);
    ctx.fillStyle = '#f472b6';
    ctx.fillText('P90', pad.l + 6, pad.t + 10);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillText('P50', pad.l + 32, pad.t + 10);
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText('P10', pad.l + 58, pad.t + 10);

    const tipItems = slice.map((r, i) => ({ r, p: probSlice[i] }));
    this._bindChartTooltip(canvas, tipItems, ({ r, p }) => {
      const probLine = p
        ? `<br/>P10/P50/P90: ${this.fmtDepth(p.netSnowP10Cm, false)} / ${this.fmtDepth(p.netSnowP50Cm, false)} / ${this.fmtDepth(p.netSnowP90Cm)}`
        : '';
      const crysLine = r.crystalMorphology
        ? `<br/>Kristal: ${r.crystalMorphology.shortLabel} (${r.crystalMorphology.densityKgM3} kg/m³)`
        : '';
      return `<strong>${r.time.slice(5, 16).replace('T', ' ')}</strong><br/>Faz: ${r.phase} • Yağış: ${this.fmtPrecip(r.precipMm)}<br/>Net Kar: ${this.fmtDepth(r.netSnowDepthCm)} (SLR ${r.slr}:1)${probLine}${crysLine}`;
    });
  }

  renderTempEnsembleChart(analysis) {
    const canvas = document.getElementById('temp-chart-canvas');
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 230;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const hours = this.tempHorizon === '14d' ? 14 * 24 : 48;
    const step = this.tempHorizon === '14d' ? 3 : 1;
    const end = Math.min(analysis.ensemble.times.length, analysis.nowIdx + hours);

    const pts = [];
    for (let i = analysis.nowIdx; i < end; i += step) {
      pts.push({
        time: analysis.ensemble.times[i],
        t: analysis.ensemble.temperature_2m[i],
        low: analysis.ensemble.tempLow80[i],
        high: analysis.ensemble.tempHigh80[i],
        frost: analysis.simRows[i]?.albedoFrost?.adjustedTempC ?? analysis.ensemble.temperature_2m[i]
      });
    }
    if (pts.length < 2) return;

    const allT = pts.flatMap((p) => [p.low, p.high, p.frost]);
    const minT = Math.floor(Math.min(...allT) - 2);
    const maxT = Math.ceil(Math.max(...allT) + 2);

    const pad = { l: 42, r: 16, t: 18, b: 28 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    const xOf = (i) => pad.l + (i / (pts.length - 1)) * plotW;
    const yOf = (t) => pad.t + plotH - ((t - minT) / Math.max(1, maxT - minT)) * plotH;

    if (minT < 0 && maxT > 0) {
      const y0 = yOf(0);
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, y0);
      ctx.lineTo(pad.l + plotW, y0);
      ctx.stroke();
      ctx.restore();
    }

    ctx.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(p.high));
      else ctx.lineTo(xOf(i), yOf(p.high));
    });
    for (let i = pts.length - 1; i >= 0; i--) {
      ctx.lineTo(xOf(i), yOf(pts[i].low));
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fill();

    ctx.save();
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.78)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(p.frost));
      else ctx.lineTo(xOf(i), yOf(p.frost));
    });
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(p.t));
      else ctx.lineTo(xOf(i), yOf(p.t));
    });
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px Inter, sans-serif';
    ctx.fillText(this.fmtTemp(maxT), 4, pad.t + 8);
    ctx.fillText(this.fmtTemp(minT), 4, pad.t + plotH);

    const tickEvery = Math.max(1, Math.floor(pts.length / 6));
    pts.forEach((p, i) => {
      if (i % tickEvery === 0) {
        ctx.fillText(
          this.tempHorizon === '14d' ? p.time.slice(5, 10) : p.time.slice(11, 16),
          xOf(i) - 12,
          h - 8
        );
      }
    });

    this._bindChartTooltip(canvas, pts, (p) =>
      `<strong>${p.time.slice(5, 16).replace('T', ' ')}</strong><br/>Tahmin: ${this.fmtTemp(p.t)}<br/>%80 Bant: ${this.fmtTemp(p.low)} .. ${this.fmtTemp(p.high)}<br/>Albedo Ayazı: ${this.fmtTemp(p.frost)}`
    );
  }

  renderWindRose(analysis) {
    const canvas = document.getElementById('windrose-canvas');
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const size = 230;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const maxR = size * 0.38;

    const bins = Array.from({ length: 16 }, () => ({ count: 0, speedSum: 0 }));
    const end = Math.min(analysis.ensemble.times.length, analysis.nowIdx + 48);
    for (let i = analysis.nowIdx; i < end; i++) {
      const dir = safeNum(analysis.ensemble.wind_direction_10m[i], 0);
      const spd = safeNum(analysis.ensemble.wind_speed_10m[i], 0);
      const idx = Math.round(((dir % 360) / 22.5)) % 16;
      bins[idx].count++;
      bins[idx].speedSum += spd;
    }
    const maxCount = Math.max(1, ...bins.map((b) => b.count));

    ctx.strokeStyle = 'rgba(148,163,184,0.18)';
    [0.33, 0.66, 1].forEach((f) => {
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * f, 0, Math.PI * 2);
      ctx.stroke();
    });

    bins.forEach((b, i) => {
      if (b.count === 0) return;
      const avgSpd = b.speedSum / b.count;
      const r = (b.count / maxCount) * maxR;
      const a0 = ((i * 22.5 - 9.5 - 90) * Math.PI) / 180;
      const a1 = ((i * 22.5 + 9.5 - 90) * Math.PI) / 180;

      ctx.fillStyle = avgSpd > 35 ? 'rgba(244, 63, 94, 0.78)' : avgSpd > 20 ? 'rgba(250, 204, 21, 0.75)' : 'rgba(56, 189, 248, 0.72)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, a0, a1);
      ctx.closePath();
      ctx.fill();
    });

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 11px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('K', cx, 14);
    ctx.fillText('G', cx, size - 6);
    ctx.fillText('D', size - 10, cy + 4);
    ctx.fillText('B', 10, cy + 4);
  }

  renderPressureHumidityChart(analysis) {
    const canvas = document.getElementById('press-rh-canvas');
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 230;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const end = Math.min(analysis.ensemble.times.length, analysis.nowIdx + 48);
    const items = [];
    for (let i = analysis.nowIdx; i < end; i++) {
      items.push({
        time: analysis.ensemble.times[i],
        p: analysis.ensemble.surface_pressure[i],
        rh: analysis.ensemble.relative_humidity_2m[i]
      });
    }
    if (items.length < 2) return;

    const minP = Math.floor(Math.min(...items.map((x) => x.p)) - 2);
    const maxP = Math.ceil(Math.max(...items.map((x) => x.p)) + 2);
    const pad = { l: 42, r: 36, t: 18, b: 26 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const xOf = (i) => pad.l + (i / (items.length - 1)) * plotW;
    const yOfP = (p) => pad.t + plotH - ((p - minP) / Math.max(1, maxP - minP)) * plotH;
    const yOfRh = (rh) => pad.t + plotH - (clamp(rh, 0, 100) / 100) * plotH;

    ctx.strokeStyle = 'rgba(16, 185, 129, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    items.forEach((x, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOfRh(x.rh));
      else ctx.lineTo(xOf(i), yOfRh(x.rh));
    });
    ctx.stroke();

    ctx.strokeStyle = '#a78bfa';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    items.forEach((x, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOfP(x.p));
      else ctx.lineTo(xOf(i), yOfP(x.p));
    });
    ctx.stroke();

    ctx.fillStyle = '#a78bfa';
    ctx.font = '10px Inter, sans-serif';
    ctx.fillText(`${maxP} hPa`, 2, pad.t + 8);
    ctx.fillText(`${minP} hPa`, 2, pad.t + plotH);

    ctx.fillStyle = '#34d399';
    ctx.fillText('100%', w - 32, pad.t + 8);
    ctx.fillText('0%', w - 24, pad.t + plotH);

    this._bindChartTooltip(canvas, items, (x) =>
      `<strong>${x.time.slice(5, 16).replace('T', ' ')}</strong><br/>Basınç: ${x.p.toFixed(1)} hPa<br/>Nem: %${Math.round(x.rh)}`
    );
  }

  renderCelestialDome(analysis) {
    const cel = analysis.celestial;
    const wrap = document.getElementById('celestial-dome-container');
    if (!wrap) return;

    const w = 340;
    const h = 174;
    const cx = w / 2;
    const cy = 112;
    const rx = 132;
    const ryAbove = 90;
    const ryBelow = 38;

    const sunIsDay = cel.sunAltDeg >= 0;
    let sunX, sunY;
    if (sunIsDay) {
      const sunProgress = clamp((cel.sunAzDeg - 65) / 230, 0, 1);
      const sunAngle = Math.PI * (1 - sunProgress);
      sunX = cx + Math.cos(sunAngle) * rx;
      sunY = cy - Math.sin(sunAngle) * ryAbove;
    } else {
      // Night orbit underneath horizon on dashed sub-horizon loop
      const nightProgress = clamp((cel.sunAltDeg + 65) / 65, 0.08, 0.92);
      const nightAngle = Math.PI * nightProgress;
      sunX = cx + Math.cos(nightAngle) * rx;
      sunY = cy + Math.sin(nightAngle) * ryBelow;
    }

    const moonAngle = Math.PI * clamp(1 - cel.phaseFrac, 0.12, 0.88);
    const moonX = cx + Math.cos(moonAngle) * (rx * 0.82);
    const moonY = cel.moonAltDeg >= 0 ? cy - Math.sin(moonAngle) * (ryAbove * 0.8) : cy + Math.sin(moonAngle) * 26;

    // 24h UV & Solar Radiation strip
    const uvCells = [];
    for (let i = analysis.nowIdx; i < Math.min(analysis.ensemble.times.length, analysis.nowIdx + 24); i += 2) {
      const uv = safeNum(analysis.ensemble.uv_index[i], 0);
      const hr = analysis.ensemble.times[i].slice(11, 13);
      const bg = uv >= 6 ? '#fb7185' : uv >= 3 ? '#fbbf24' : uv >= 1 ? '#38bdf8' : 'rgba(255,255,255,0.14)';
      uvCells.push(`<div class="uv-cell" title="${hr}:00 • UV ${uv}"><span style="background:${bg}"></span><small>${hr}</small></div>`);
    }

    const moonSvgMini = getMoonDiskSVG(cel.moonIllumPct, cel.phaseFrac, 18);

    wrap.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" class="celestial-svg">
        <defs>
          <linearGradient id="domeGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="rgba(56,189,248,0.22)" />
            <stop offset="100%" stop-color="rgba(15,23,42,0.02)" />
          </linearGradient>
          <radialGradient id="sunHalo">
            <stop offset="0%" stop-color="rgba(253, 224, 71, 0.95)" />
            <stop offset="45%" stop-color="rgba(251, 191, 36, 0.45)" />
            <stop offset="100%" stop-color="rgba(251, 191, 36, 0)" />
          </radialGradient>
        </defs>
        <path d="M ${cx - rx} ${cy} A ${rx} ${ryAbove} 0 0 1 ${cx + rx} ${cy}" fill="url(#domeGrad)" stroke="rgba(255,255,255,0.34)" stroke-width="1.6"/>
        <path d="M ${cx + rx} ${cy} A ${rx} ${ryBelow} 0 0 1 ${cx - rx} ${cy}" fill="none" stroke="rgba(148,163,184,0.34)" stroke-width="1.3" stroke-dasharray="4 4"/>
        <line x1="14" y1="${cy}" x2="${w - 14}" y2="${cy}" stroke="rgba(255,255,255,0.28)" stroke-width="1.2" stroke-dasharray="4 4"/>
        <text x="14" y="${cy - 8}" fill="rgba(255,255,255,0.72)" font-size="10" text-anchor="start">Doğu (${cel.sunrise})</text>
        <text x="${w - 14}" y="${cy - 8}" fill="rgba(255,255,255,0.72)" font-size="10" text-anchor="end">Batı (${cel.sunset})</text>
        ${sunIsDay ? `<circle cx="${sunX.toFixed(1)}" cy="${sunY.toFixed(1)}" r="18" fill="url(#sunHalo)" />` : `<circle cx="${sunX.toFixed(1)}" cy="${sunY.toFixed(1)}" r="11" fill="rgba(251, 191, 36, 0.22)" />`}
        <circle cx="${sunX.toFixed(1)}" cy="${sunY.toFixed(1)}" r="6" fill="${sunIsDay ? '#fef08a' : '#d97706'}" stroke="rgba(255,255,255,0.72)" stroke-width="1.2" />
        <g transform="translate(${(moonX - 9).toFixed(1)}, ${(moonY - 9).toFixed(1)})">${getMoonDiskSVG(cel.moonIllumPct, cel.phaseFrac, 18)}</g>
      </svg>
      <div class="celestial-meta">
        <div><span>Aktif Işık Penceresi</span><strong>${cel.lightWindow}</strong></div>
        <div><span>Altın Saat (Golden)</span><strong>${cel.goldenMorning} • ${cel.goldenEvening}</strong></div>
        <div><span>Mavi Saat (Blue)</span><strong>${cel.blueMorning} • ${cel.blueEvening}</strong></div>
        <div><span>Astronomik Karanlık</span><strong>${cel.astroDark}</strong></div>
        <div><span>Ay Evresi</span><strong class="moon-meta-inline">${moonSvgMini} ${cel.moonPhaseName} (%${cel.moonIllumPct})</strong></div>
        <div><span>Güneş Açısı</span><strong>Yük. ${cel.sunAltDeg}° / Azm. ${cel.sunAzDeg}°</strong></div>
      </div>
      <div class="uv-strip-box">
        <span class="card-kicker">24 SAATLİK UV İNDEKSİ</span>
        <div class="uv-strip">${uvCells.join('')}</div>
      </div>
    `;
  }

  renderMapPointCard(spot, { onClose, onMakeStation } = {}) {
    const card = document.getElementById('map-point-card');
    if (!card) return;
    if (!spot) {
      card.classList.remove('open');
      card.setAttribute('aria-hidden', 'true');
      return;
    }

    card.classList.add('open');
    card.setAttribute('aria-hidden', 'false');
    card.innerHTML = `
      <div class="mpc-head">
        <div>
          <span class="card-kicker">📍 NOKTA TELEMETRİSİ</span>
          <strong>${spot.lat.toFixed(3)}°K, ${spot.lon.toFixed(3)}°D • ${this.fmtElev(spot.elevationM)}</strong>
        </div>
        <button type="button" id="mpc-close-btn" class="glass-pill-btn icon-only btn-xs">✕</button>
      </div>
      <div class="mpc-grid">
        <div class="mpc-cell"><span>Sıcaklık</span><strong>${this.fmtTemp(spot.tempC)}</strong></div>
        <div class="mpc-cell"><span>0°C Donma Sınırı</span><strong>${this.fmtElev(spot.freezingLevelM)}</strong></div>
        <div class="mpc-cell"><span>Rüzgar &amp; Hamle</span><strong>${this.fmtSpeed(spot.windKmh)} / ${this.fmtSpeed(spot.windGustKmh)}</strong></div>
        <div class="mpc-cell"><span>Yağış / Kar Örtüsü</span><strong>${this.fmtPrecip(spot.precipMm)} • ${this.fmtDepth(spot.snowDepthCm)}</strong></div>
        <div class="mpc-cell"><span>CAPE Enerjisi</span><strong>${spot.cape} J/kg</strong></div>
        <div class="mpc-cell"><span>MSL Basınç</span><strong>${spot.pressureHpa} hPa</strong></div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <small class="card-sub-meta">${spot.loadingSpot ? 'Yüksek çözünürlüklü veri alınıyor...' : 'Canlı Grid + Spot API'}</small>
        <button type="button" id="mpc-select-station-btn" class="glass-pill-btn pill-accent btn-xs">İstasyonu Buraya Taşı</button>
      </div>
    `;

    const closeBtn = document.getElementById('mpc-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', () => {
      card.classList.remove('open');
      card.setAttribute('aria-hidden', 'true');
      if (onClose) onClose();
    });
    const pickBtn = document.getElementById('mpc-select-station-btn');
    if (pickBtn) pickBtn.addEventListener('click', () => {
      if (onMakeStation) onMakeStation(spot);
    });
  }

  renderRainViewerBar(meta, frameIdx, activeLayer, hourOffset) {
    const bar = document.getElementById('rv-radar-bar');
    const badge = document.getElementById('rv-frame-badge');
    const slider = document.getElementById('rv-frame-slider');
    if (!bar || !badge || !slider) return;

    const showBar = activeLayer === 'radar' && safeNum(hourOffset, 0) <= 0 && meta?.radarFrames?.length > 0;
    bar.classList.toggle('hidden', !showBar);
    if (!showBar) return;

    slider.max = String(meta.radarFrames.length - 1);
    const idx = clamp(frameIdx >= 0 ? frameIdx : meta.radarFrames.length - 1, 0, meta.radarFrames.length - 1);
    slider.value = String(idx);
    const fr = meta.radarFrames[idx];
    const dt = new Date(fr.time * 1000);
    const hhmm = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
    const diffMin = Math.round((fr.time * 1000 - meta.radarFrames[meta.radarFrames.length - 1].time * 1000) / 60000);
    const tag = diffMin === 0 ? 'Canlı' : `${diffMin} dk`;
    badge.textContent = `📡 RainViewer: ${hhmm} (${tag})`;
  }

  _moveRouteVehicleToWaypoint(wp, routeReport) {
    if (!wp || !routeReport) return;
    const scrubEl = document.getElementById('route-scrub-strip');
    if (scrubEl) {
      const riskBadgeColor = wp.riskColor || '#38bdf8';
      scrubEl.innerHTML =
        `<strong style="color:${riskBadgeColor}">${routeReport.vehicleIcon} ${wp.km} km • Varış ${wp.etaLabel}</strong> • Rakım: <b>${this.fmtElev(wp.elevationM)}</b> ` +
        `• Yol T: <b>${this.fmtTemp(wp.roadSurfaceTemp)}</b> (Hava ${this.fmtTemp(wp.tempC)}) • Faz: <b>${wp.phase}</b> ` +
        `• Yan Rüzgar: <b>${this.fmtSpeed(wp.crosswindGustKmh)}</b> (${wp.crosswindLevel}) • Görüş: <b>${(wp.visibilityM / 1000).toFixed(1)} km</b> • Gizli Buz: <b>%${wp.blackIceRisk}</b>`;
    }

    if (this._routeMiniMap && this._routeVehicleMarker && typeof window.L !== 'undefined') {
      this._routeVehicleMarker.setLatLng([wp.lat, wp.lon]);
    } else {
      this._renderRouteMiniMapFallbackCanvas(routeReport, wp);
    }
  }

  _renderRouteMiniMapFallbackCanvas(routeReport, activeWp = null) {
    const host = document.getElementById('route-mini-map');
    if (!host || !routeReport?.waypoints?.length) return;
    let canvas = host.querySelector('canvas.route-fallback-canvas');
    if (!canvas) {
      host.innerHTML = '';
      canvas = document.createElement('canvas');
      canvas.className = 'route-fallback-canvas';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      host.appendChild(canvas);
    }
    const rect = host.getBoundingClientRect();
    const w = Math.max(240, rect.width);
    const h = Math.max(220, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#080f1e';
    ctx.fillRect(0, 0, w, h);

    const path = routeReport.displayPath?.length ? routeReport.displayPath : routeReport.waypoints;
    const lats = path.map((p) => p.lat);
    const lons = path.map((p) => p.lon);
    const minLat = Math.min(...lats) - 0.35;
    const maxLat = Math.max(...lats) + 0.35;
    const minLon = Math.min(...lons) - 0.45;
    const maxLon = Math.max(...lons) + 0.45;
    const proj = (lat, lon) => ({
      x: 24 + ((lon - minLon) / Math.max(0.1, maxLon - minLon)) * (w - 48),
      y: h - 24 - ((lat - minLat) / Math.max(0.1, maxLat - minLat)) * (h - 48)
    });

    const wps = routeReport.waypoints;
    const nearestWpColor = (frac) => {
      const idx = clamp(Math.round(frac * (wps.length - 1)), 0, wps.length - 1);
      return wps[idx]?.riskColor || '#38bdf8';
    };

    ctx.lineWidth = 4.5;
    ctx.lineCap = 'round';
    for (let i = 1; i < path.length; i++) {
      const p1 = proj(path[i - 1].lat, path[i - 1].lon);
      const p2 = proj(path[i].lat, path[i].lon);
      ctx.strokeStyle = nearestWpColor(path[i].frac ?? i / path.length);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    wps.forEach((wp) => {
      if (wp.isPass || wp.isViaduct) {
        const pt = proj(wp.lat, wp.lon);
        ctx.fillStyle = wp.isPass ? '#fbbf24' : '#38bdf8';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    const vWp = activeWp || wps[0];
    const vp = proj(vWp.lat, vWp.lon);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(vp.x, vp.y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(routeReport.vehicleIcon || '🚗', vp.x, vp.y + 5);
  }

  _renderRouteMiniMap(routeReport) {
    const host = document.getElementById('route-mini-map');
    if (!host || !routeReport?.waypoints?.length) return;

    if (typeof window.L === 'undefined') {
      this._renderRouteMiniMapFallbackCanvas(routeReport);
      return;
    }
    const L = window.L;

    if (!this._routeMiniMap) {
      this._routeMiniMap = L.map(host, {
        zoomControl: false,
        attributionControl: false,
        scrollWheelZoom: false
      });
      if (!this._routeMapRO && typeof ResizeObserver !== 'undefined') {
        this._routeMapRO = new ResizeObserver(() => {
          if (this._routeMiniMap && host.offsetWidth > 40) {
            this._routeMiniMap.invalidateSize({ animate: false });
          }
        });
        this._routeMapRO.observe(host);
      }
      const rBase = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        maxNativeZoom: 16,
        maxZoom: 18
      }).addTo(this._routeMiniMap);
      const rRef = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
        maxNativeZoom: 16,
        maxZoom: 18,
        opacity: 0.78
      }).addTo(this._routeMiniMap);
      let rErrs = 0;
      let rOsmErrs = 0;
      rBase.on('tileerror', () => {
        rErrs++;
        if (rErrs === 4) {
          if (this._routeMiniMap.hasLayer(rBase)) this._routeMiniMap.removeLayer(rBase);
          if (this._routeMiniMap.hasLayer(rRef)) this._routeMiniMap.removeLayer(rRef);
          const rOsm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxNativeZoom: 19,
            maxZoom: 18,
            className: 'osm-dark-fallback-tile'
          }).addTo(this._routeMiniMap);
          rOsm.on('tileerror', () => {
            rOsmErrs++;
            if (rOsmErrs >= 4) this._renderRouteMiniMapFallbackCanvas(routeReport);
          });
        }
      });
      this._routeMapLayers = L.layerGroup().addTo(this._routeMiniMap);
    }

    this._routeMiniMap.invalidateSize({ animate: false });
    this._routeMapLayers.clearLayers();
    this._routeVehicleMarker = null;

    const wps = routeReport.waypoints;
    const path = routeReport.displayPath?.length >= 2 ? routeReport.displayPath : wps;

    const nearestWpColor = (frac) => {
      const idx = clamp(Math.round(frac * (wps.length - 1)), 0, wps.length - 1);
      return wps[idx]?.riskColor || '#34d399';
    };

    // Draw color-segmented highway polyline matching exact waypoint risk colors
    const boundsPts = [];
    let curBucketColor = nearestWpColor(path[0].frac ?? 0);
    let curSegPts = [[path[0].lat, path[0].lon]];
    boundsPts.push([path[0].lat, path[0].lon]);

    for (let i = 1; i < path.length; i++) {
      const pt = path[i];
      const ll = [pt.lat, pt.lon];
      boundsPts.push(ll);
      const col = nearestWpColor(pt.frac ?? i / Math.max(1, path.length - 1));
      curSegPts.push(ll);
      if (col !== curBucketColor || i === path.length - 1) {
        L.polyline(curSegPts, {
          color: curBucketColor,
          weight: 5.5,
          opacity: 0.92,
          lineJoin: 'round'
        }).addTo(this._routeMapLayers);
        curBucketColor = col;
        curSegPts = [ll];
      }
    }

    // Pass & Viaduct markers + Start/End pins
    wps.forEach((wp) => {
      if (wp.isPass || wp.isViaduct) {
        const sym = wp.isPass ? '⛰️' : '🌉';
        const badgeIcon = L.divIcon({
          className: 'pass-pin-badge',
          html: sym,
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        });
        L.marker([wp.lat, wp.lon], { icon: badgeIcon })
          .bindTooltip(
            `<b>${wp.isPass ? 'Dağ Geçidi' : 'Viyadük / Açık Sırt'}</b> (${wp.km}. km • ${this.fmtElev(wp.elevationM)})<br/>` +
            `Varış: ${wp.etaLabel} • Yol T: ${this.fmtTemp(wp.roadSurfaceTemp)} • ${wp.phase}<br/>` +
            `Yan Rüzgar: ${this.fmtSpeed(wp.crosswindGustKmh)} • Risk: ${wp.riskTierLabel}`,
            { direction: 'top' }
          )
          .addTo(this._routeMapLayers);
      }
    });

    const pStart = wps[0];
    const pEnd = wps[wps.length - 1];
    L.circleMarker([pStart.lat, pStart.lon], { radius: 6.5, color: '#ffffff', fillColor: '#34d399', fillOpacity: 1, weight: 2 })
      .bindTooltip(`Başlangıç: ${routeReport.originName} (${routeReport.departureLabel})`)
      .addTo(this._routeMapLayers);
    L.circleMarker([pEnd.lat, pEnd.lon], { radius: 6.5, color: '#ffffff', fillColor: '#38bdf8', fillOpacity: 1, weight: 2 })
      .bindTooltip(`Varış: ${routeReport.destinationName} (${routeReport.arrivalLabel})`)
      .addTo(this._routeMapLayers);

    // Movable Vehicle Cursor Marker synced with the Elevation Chart
    const vIcon = L.divIcon({
      className: 'vehicle-pin-badge',
      html: routeReport.vehicleIcon || '🚗',
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
    const initWp = this._routeHoverIdx !== null && wps[this._routeHoverIdx] ? wps[this._routeHoverIdx] : wps[0];
    this._routeVehicleMarker = L.marker([initWp.lat, initWp.lon], { icon: vIcon, zIndexOffset: 900 }).addTo(this._routeMapLayers);

    if (boundsPts.length >= 2) {
      this._routeMiniMap.fitBounds(boundsPts, { padding: [22, 22], animate: false });
      setTimeout(() => {
        if (this._routeMiniMap && host.offsetWidth > 40) {
          this._routeMiniMap.invalidateSize({ animate: false });
          this._routeMiniMap.fitBounds(boundsPts, { padding: [22, 22], animate: false });
        }
      }, 180);
    }
  }

  _drawRouteElevationCanvas(routeReport, hoverIdx = null) {
    const canvas = document.getElementById('route-chart-canvas');
    if (!canvas || !routeReport?.waypoints?.length) return;

    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 230;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const wps = routeReport.waypoints;
    const maxElev = Math.max(500, ...wps.map((p) => p.elevationM)) * 1.15;
    const pad = { l: 48, r: 44, t: 24, b: 34 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const xOf = (i) => pad.l + (i / Math.max(1, wps.length - 1)) * plotW;
    const yOfE = (e) => pad.t + plotH - (e / maxElev) * plotH;

    // Terrain fill
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t + plotH);
    wps.forEach((wp, i) => ctx.lineTo(xOf(i), yOfE(wp.elevationM)));
    ctx.lineTo(pad.l + plotW, pad.t + plotH);
    ctx.closePath();
    const tGrad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
    tGrad.addColorStop(0, 'rgba(56, 189, 248, 0.36)');
    tGrad.addColorStop(1, 'rgba(15, 23, 42, 0.88)');
    ctx.fillStyle = tGrad;
    ctx.fill();

    // Risk-colored terrain ridge outline matching the mini-map colors!
    ctx.lineWidth = 3;
    for (let i = 1; i < wps.length; i++) {
      ctx.strokeStyle = wps[i].riskColor || '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(xOf(i - 1), yOfE(wps[i - 1].elevationM));
      ctx.lineTo(xOf(i), yOfE(wps[i].elevationM));
      ctx.stroke();
    }

    // Air Temp & Road Surface Temp lines
    const allTemps = wps.flatMap((p) => [p.tempC, p.roadSurfaceTemp]);
    const minT = Math.min(...allTemps) - 2;
    const maxT = Math.max(...allTemps) + 2;
    const yOfT = (t) => pad.t + plotH - ((t - minT) / Math.max(1, maxT - minT)) * plotH;

    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    wps.forEach((wp, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOfT(wp.tempC));
      else ctx.lineTo(xOf(i), yOfT(wp.tempC));
    });
    ctx.stroke();

    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    wps.forEach((wp, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOfT(wp.roadSurfaceTemp));
      else ctx.lineTo(xOf(i), yOfT(wp.roadSurfaceTemp));
    });
    ctx.stroke();
    ctx.setLineDash([]);

    wps.forEach((wp, i) => {
      const x = xOf(i);
      const y = yOfE(wp.elevationM);
      if (wp.isPass || wp.isViaduct || wp.segmentRiskScore >= 50) {
        ctx.fillStyle = wp.riskColor || '#f59e0b';
        ctx.beginPath();
        ctx.arc(x, y, wp.isHighestPass ? 5.5 : 4, 0, Math.PI * 2);
        ctx.fill();
      }
      if (wp.isHighestPass) {
        ctx.fillStyle = '#fef08a';
        ctx.font = '700 10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(`⛰️ Geçit ${wp.elevationM}m (${wp.etaLabel})`, clamp(x - 45, pad.l, w - 145), Math.max(14, y - 10));
      }
      if (i % 4 === 0 || i === wps.length - 1) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '9.5px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(`${Math.round(wp.km)}km`, x - 11, h - 18);
        ctx.fillStyle = '#7dd3fc';
        ctx.fillText(wp.etaLabel, x - 11, h - 6);
      }
    });

    if (hoverIdx !== null && wps[hoverIdx]) {
      const hx = xOf(hoverIdx);
      const hy = yOfE(wps[hoverIdx].elevationM);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.t);
      ctx.lineTo(hx, pad.t + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.fillStyle = '#38bdf8';
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`${Math.round(maxElev)}m`, 4, pad.t + 8);
    ctx.fillStyle = '#fbbf24';
    ctx.fillText(`Hava ${Math.round(maxT)}°`, w - 46, pad.t + 8);
    ctx.fillStyle = '#fb7185';
    ctx.fillText(`Asfalt`, w - 42, pad.t + 20);
  }

  renderRouteProfile(routeReport, { onSelectAlternative, onApplyRecommendedDeparture } = {}) {
    const summaryEl = document.getElementById('route-summary-box');
    const canvas = document.getElementById('route-chart-canvas');
    if (!routeReport || !canvas) return;
    this._routeActiveReport = routeReport;

    const srcPill = document.getElementById('route-source-pill');
    if (srcPill) {
      const m = routeReport.routeSourceMode;
      const cacheTime = routeReport.routeCacheTimestamp
        ? new Date(routeReport.routeCacheTimestamp).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
        : '';
      if (m === 'live-osrm') {
        srcPill.textContent = 'OSRM Gerçek Otoyol';
        srcPill.className = 'status-pill pill-live';
      } else if (m === 'backup-osrm-de') {
        srcPill.textContent = 'OSRM Yedek (OSM.de)';
        srcPill.className = 'status-pill pill-live';
      } else if (m === 'rate-limited-cache' || m === 'stale-cache') {
        srcPill.textContent = cacheTime ? `Önbellek Rota (${cacheTime})` : 'Önbellek Rota';
        srcPill.className = 'status-pill pill-fallback';
      } else {
        srcPill.textContent = 'Koridor Yedeği';
        srcPill.className = 'status-pill pill-cache';
      }
    }

    const altBar = document.getElementById('route-alternatives-bar');
    if (altBar) {
      if (routeReport.alternatives?.length > 1) {
        altBar.innerHTML = routeReport.alternatives
          .map(
            (alt) =>
              `<button type="button" class="route-alt-pill ${alt.index === routeReport.activeRouteIndex ? 'active' : ''}" data-alt="${alt.index}">` +
              `${alt.index === 0 ? 'Ana Rota' : `Alternatif ${alt.index}`}: ${alt.distanceKm} km • ${alt.durationLabel}</button>`
          )
          .join('');
        altBar.querySelectorAll('.route-alt-pill').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (onSelectAlternative) onSelectAlternative(Number(btn.dataset.alt));
          });
        });
      } else {
        altBar.innerHTML = `<span class="route-alt-pill active">🛣️ ${routeReport.activeRouteSummary || 'Ana Karayolu'} • ${routeReport.totalDistanceKm} km • ${routeReport.durationLabel} (${routeReport.vehicleLabel})</span>`;
      }
    }

    const advisorEl = document.getElementById('route-advisor-banner');
    if (advisorEl) {
      const showApply = routeReport.advisorBest && routeReport.advisorBest.offsetHours > 0;
      advisorEl.innerHTML = `
        <span>🛡️ <strong>En Güvenli Kalkış Danışmanı:</strong> ${routeReport.advisorText}</span>
        ${showApply ? `<button type="button" id="apply-safest-dep-btn" class="glass-pill-btn btn-xs pill-accent">Önerilen Saate Ayarla (${routeReport.advisorBest.departureLabel})</button>` : ''}
      `;
      const applyBtn = document.getElementById('apply-safest-dep-btn');
      if (applyBtn && onApplyRecommendedDeparture) {
        applyBtn.addEventListener('click', () => onApplyRecommendedDeparture(routeReport.advisorBest.departureMs));
      }
    }

    summaryEl.innerHTML = `
      <div class="route-kpis">
        <div><span>Güzergah &amp; ETA</span><strong>${routeReport.originName} → ${routeReport.destinationName} (${routeReport.departureLabel}–${routeReport.arrivalLabel})</strong></div>
        <div><span>Mesafe &amp; Geçit (${routeReport.passCount} Geçit • ${routeReport.viaductCount} Viyadük)</span><strong>${routeReport.totalDistanceKm} km • ${this.fmtElev(routeReport.maxPassElevation)} (${routeReport.maxPassKm}. km)</strong></div>
        <div><span>Maks. Yan Rüzgar (${routeReport.vehicleLabel})</span><strong>${this.fmtSpeed(routeReport.maxCrosswindKmh)} • Hamle ${this.fmtSpeed(routeReport.maxWindGustKmh)}</strong></div>
        <div><span>En Düşük Asfalt T &amp; Görüş</span><strong>${this.fmtTemp(routeReport.minRouteTempC)} • Min ${(routeReport.minVisibilityM / 1000).toFixed(1)} km</strong></div>
      </div>
      <div class="route-kpis" style="grid-template-columns: 1fr 1fr 1.4fr;">
        <div><span>Föhn &amp; Oroğrafik</span><strong>Föhn +${routeReport.maxFohnWarmingC}°C • Yağış +%${routeReport.maxOrographicBoostPct}</strong></div>
        <div><span>Buz Yükü &amp; Rotör</span><strong>${routeReport.maxIceLoadMm} mm (${routeReport.maxIceLoadGm} g/m) • ${routeReport.maxRotorRiskLabel}</strong></div>
        <div><span>4D Güzergah Riski (%${routeReport.overallRiskScore})</span><strong class="${routeReport.overallRiskScore >= 65 ? 'accent-rose' : routeReport.overallRiskScore >= 35 ? 'accent-amber' : 'accent-emerald'}">${routeReport.routeVerdict}</strong></div>
      </div>
    `;

    this._renderRouteMiniMap(routeReport);
    this._drawRouteElevationCanvas(routeReport, this._routeHoverIdx);

    const wps = routeReport.waypoints;
    if (wps[0]) {
      this._moveRouteVehicleToWaypoint(wps[0], routeReport);
    }

    this._bindChartTooltip(
      canvas,
      wps,
      (wp) =>
        `<strong>${wp.km} km • Varış ${wp.etaFull} • Rakım ${this.fmtElev(wp.elevationM)}</strong><br/>` +
        `Yol Yüzey T: ${this.fmtTemp(wp.roadSurfaceTemp)} (Hava ${this.fmtTemp(wp.tempC)}) • Faz: ${wp.phase}<br/>` +
        `Yan Rüzgar: ${this.fmtSpeed(wp.crosswindGustKmh)} (${wp.crosswindLevel}) • Görüş: ${(wp.visibilityM / 1000).toFixed(1)} km<br/>` +
        `Buz Yükü: ${wp.iceLoadMm} mm • Gizli Buz: %${wp.blackIceRisk} • Risk: <b style="color:${wp.riskColor}">${wp.riskTierLabel} (%${wp.segmentRiskScore})</b>`,
      'x',
      (idx, wp) => {
        this._routeHoverIdx = idx;
        this._moveRouteVehicleToWaypoint(wp, routeReport);
        this._drawRouteElevationCanvas(routeReport, idx);
      }
    );

    this.renderCrossSectionTunnel(routeReport);
  }

  renderCrossSectionTunnel(routeReport) {
    const canvas = document.getElementById('cross-section-canvas');
    if (!canvas || !routeReport?.waypoints?.length) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 270;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const wps = routeReport.waypoints;
    const maxAlt = 5500;
    const pad = { l: 58, r: 58, t: 22, b: 30 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const xOf = (i) => pad.l + (i / Math.max(1, wps.length - 1)) * plotW;
    const yOfAlt = (alt) => pad.t + plotH - (clamp(alt, 0, maxAlt) / maxAlt) * plotH;

    // 2.5D Background atmosphere gradient
    const skyGrad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
    skyGrad.addColorStop(0, 'rgba(15, 23, 42, 0.92)');
    skyGrad.addColorStop(0.55, 'rgba(30, 58, 138, 0.25)');
    skyGrad.addColorStop(1, 'rgba(15, 23, 42, 0.72)');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(pad.l, pad.t, plotW, plotH);

    // Pressure altitude gridlines (850, 700, 500 hPa)
    [
      { alt: 1450, label: '850 hPa (~1.5km)' },
      { alt: 3000, label: '700 hPa (~3.0km)' },
      { alt: 5500, label: '500 hPa (~5.5km)' }
    ].forEach((lvl) => {
      const y = yOfAlt(lvl.alt);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '9.5px Inter, sans-serif';
      ctx.fillText(lvl.label, 4, y + 3);
    });

    // Cloud decks (Low, Mid, High) & Precipitation Curtains
    const colW = plotW / Math.max(1, wps.length - 1);
    wps.forEach((wp, i) => {
      const x = xOf(i);
      const yTerr = yOfAlt(wp.elevationM);

      // High cloud (4200-5100m)
      if (wp.cloudHigh > 18) {
        ctx.fillStyle = `rgba(186, 230, 253, ${clamp(wp.cloudHigh / 260, 0.05, 0.34)})`;
        ctx.fillRect(x - colW * 0.5, yOfAlt(5100), colW + 1, yOfAlt(4200) - yOfAlt(5100));
      }
      // Mid cloud (2400-3800m)
      if (wp.cloudMid > 18) {
        ctx.fillStyle = `rgba(148, 163, 184, ${clamp(wp.cloudMid / 210, 0.06, 0.44)})`;
        ctx.fillRect(x - colW * 0.5, yOfAlt(3800), colW + 1, yOfAlt(2400) - yOfAlt(3800));
      }
      // Low cloud (elev+150 .. 2000m)
      if (wp.cloudLow > 18) {
        const topY = yOfAlt(Math.max(wp.elevationM + 500, 2000));
        const botY = Math.min(yTerr - 4, yOfAlt(wp.elevationM + 180));
        if (botY > topY) {
          ctx.fillStyle = `rgba(100, 116, 139, ${clamp(wp.cloudLow / 180, 0.08, 0.52)})`;
          ctx.fillRect(x - colW * 0.5, topY, colW + 1, botY - topY);
        }
      }

      // Precipitation curtain from cloud base down to terrain
      if (wp.precipMm >= 0.08) {
        const yTopP = yOfAlt(Math.max(wp.elevationM + 800, 2600));
        const yFz = yOfAlt(wp.fzLevelM);
        const curGrad = ctx.createLinearGradient(0, yTopP, 0, yTerr);
        if (wp.snowFraction >= 0.6) {
          curGrad.addColorStop(0, 'rgba(224, 242, 254, 0.48)');
          curGrad.addColorStop(1, 'rgba(125, 211, 252, 0.36)');
        } else if (wp.snowFraction >= 0.2 || wp.phase === PRECIP_PHASES.FREEZING_RAIN) {
          curGrad.addColorStop(0, 'rgba(167, 139, 250, 0.45)');
          curGrad.addColorStop(1, 'rgba(56, 189, 248, 0.32)');
        } else {
          curGrad.addColorStop(0, 'rgba(125, 211, 252, 0.36)');
          curGrad.addColorStop(1, 'rgba(16, 185, 129, 0.34)');
        }
        ctx.fillStyle = curGrad;
        ctx.fillRect(x - colW * 0.35, yTopP, colW * 0.7, Math.max(0, yTerr - yTopP));

        // Transition snow/rain streaks
        ctx.strokeStyle = wp.snowFraction >= 0.6 ? 'rgba(224, 242, 254, 0.72)' : 'rgba(52, 211, 153, 0.65)';
        ctx.lineWidth = 1.1;
        for (let k = 0; k < 3; k++) {
          const sx = x + (k - 1) * (colW * 0.2);
          const sy = yTopP + ((k * 19 + i * 11) % Math.max(12, yTerr - yTopP - 10));
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx - (yFz < sy ? 2 : 0), Math.min(yTerr - 2, sy + 9));
          ctx.stroke();
        }
      }
    });

    // 2.5D Extruded Back Ridge Shadow (depth offset +8px, -10px)
    ctx.beginPath();
    ctx.moveTo(pad.l + 8, pad.t + plotH);
    wps.forEach((wp, i) => ctx.lineTo(xOf(i) + 8, yOfAlt(wp.elevationM) - 9));
    ctx.lineTo(pad.l + plotW + 8, pad.t + plotH);
    ctx.closePath();
    ctx.fillStyle = 'rgba(30, 41, 59, 0.65)';
    ctx.fill();

    // Foreground Terrain Silhouette
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t + plotH);
    wps.forEach((wp, i) => ctx.lineTo(xOf(i), yOfAlt(wp.elevationM)));
    ctx.lineTo(pad.l + plotW, pad.t + plotH);
    ctx.closePath();
    const terrGrad = ctx.createLinearGradient(0, pad.t + plotH * 0.4, 0, pad.t + plotH);
    terrGrad.addColorStop(0, '#1e3a5f');
    terrGrad.addColorStop(1, '#090f1d');
    ctx.fillStyle = terrGrad;
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 0°C Freezing Level Curve
    ctx.save();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    wps.forEach((wp, i) => {
      const x = xOf(i);
      const y = yOfAlt(wp.fzLevelM);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#22d3ee';
    ctx.font = '700 10px Inter, sans-serif';
    ctx.fillText(`0°C Sınırı`, w - 54, clamp(yOfAlt(wps[wps.length - 1].fzLevelM) + 3, pad.t + 12, pad.t + plotH - 6));
    ctx.restore();

    // 850 hPa & 500 hPa Wind Shear Vectors
    const drawWindArrow = (x, y, spd, dirDeg, color) => {
      const ang = ((dirDeg + 90) * Math.PI) / 180;
      const len = clamp(spd / 5.5, 7, 17);
      const ex = x + Math.cos(ang) * len;
      const ey = y + Math.sin(ang) * len;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(ex, ey, 2.2, 0, Math.PI * 2);
      ctx.fill();
    };

    wps.forEach((wp, i) => {
      const x = xOf(i);
      if (i % 3 === 0 || i === wps.length - 1) {
        drawWindArrow(x, yOfAlt(1650), wp.wind850Kmh, wp.windDirDeg + 20, '#fbbf24');
        drawWindArrow(x, yOfAlt(4950), wp.wind500Kmh, wp.windDirDeg + 40, '#f472b6');
      }
      if (wp.isPass) {
        const y = yOfAlt(wp.elevationM);
        ctx.fillStyle = '#fef08a';
        ctx.font = '700 10px Inter, sans-serif';
        ctx.fillText(`⛰️ ${wp.elevationM}m`, clamp(x - 24, pad.l, w - 90), Math.max(pad.t + 14, y - 14));
      }
      if (i % 4 === 0 || i === wps.length - 1) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '9.5px Inter, sans-serif';
        ctx.fillText(`${Math.round(wp.km)} km`, x - 12, h - 8);
      }
    });

    // Legend top
    ctx.fillStyle = '#fbbf24';
    ctx.font = '600 10px Inter, sans-serif';
    ctx.fillText('→ 850 hPa', pad.l + 6, pad.t + 13);
    ctx.fillStyle = '#f472b6';
    ctx.fillText('→ 500 hPa', pad.l + 72, pad.t + 13);
    ctx.fillStyle = '#22d3ee';
    ctx.fillText('-- 0°C Sınırı', pad.l + 140, pad.t + 13);

    const metaEl = document.getElementById('cross-section-meta');
    if (metaEl) {
      metaEl.textContent = `Föhn Bölgesi: ${routeReport.fohnZoneCount} nokta • Oroğrafik: ${routeReport.windwardZoneCount} nokta • Maks. Buz Yükü: ${routeReport.maxIceLoadMm} mm`;
    }

    this._bindChartTooltip(canvas, wps, (wp) =>
      `<strong>${wp.km} km • Rakım ${this.fmtElev(wp.elevationM)} (${wp.terrainRegime})</strong><br/>0°C Sınırı: ${this.fmtElev(wp.fzLevelM)} • Bulut A/O/Y: %${wp.cloudLow}/%${wp.cloudMid}/%${wp.cloudHigh}<br/>850/500 hPa Rüzgar: ${this.fmtSpeed(wp.wind850Kmh)} / ${this.fmtSpeed(wp.wind500Kmh)}<br/>Buz Yükü: ${wp.iceLoadMm} mm (${wp.iceLoadGm} g/m) • Rotör: ${wp.rotorRiskLabel}`
    );
  }

  renderWarRoomChart(analysis) {
    const canvas = document.getElementById('warroom-canvas');
    if (!canvas || !analysis?.warRoom) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(240, rect.width - 2);
    const h = 330;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const wr = analysis.warRoom;
    const is14d = this.warRoomHorizon === '14d';
    const maxLen = Math.min(wr.times.length, is14d ? 14 * 24 : 48);
    const step = is14d ? 3 : 1;

    const indices = [];
    for (let i = 0; i < maxLen; i += step) indices.push(i);
    if (indices.length < 2) return;

    const pad = { l: 46, r: 14, t: 30, b: 24 };
    const plotW = w - pad.l - pad.r;
    const totalPlotH = h - pad.t - pad.b;
    const gap = 18;
    const trackH = (totalPlotH - gap * 2) / 3;
    const xOfIdx = (k) => pad.l + (k / (indices.length - 1)) * plotW;

    const tracks = [
      { title: 'Sıcaklık (°C)', field: 'temps', fmt: (v) => `${v.toFixed(1)}°` },
      { title: 'Basınç (hPa)', field: 'pressures', fmt: (v) => `${Math.round(v)}` },
      { title: 'Kümülatif Kar (cm)', field: 'cumSnow', fmt: (v) => `${v.toFixed(1)}cm` }
    ];

    // Outer Header Strip: "Sıcaklık (°C)" on top-left, ECMWF/NOAA/DWD legend on top-right
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(tracks[0].title, pad.l, 15);

    ctx.textAlign = 'right';
    ctx.font = '700 10px -apple-system, BlinkMacSystemFont, sans-serif';
    let rx = w - pad.r;
    [...MODELS].reverse().forEach((m) => {
      const s = wr.series[m.key];
      const lbl = `● ${m.label.split(' ')[0]}`;
      ctx.fillStyle = s.color;
      ctx.fillText(lbl, rx, 15);
      rx -= ctx.measureText(lbl).width + 12;
    });
    ctx.textAlign = 'left';

    tracks.forEach((tr, tIdx) => {
      const topY = pad.t + tIdx * (trackH + gap);
      const vals = MODELS.flatMap((m) => indices.map((i) => wr.series[m.key][tr.field][i]));
      let minV = Math.min(...vals);
      let maxV = Math.max(...vals);
      if (maxV - minV < 1) { maxV += 1; minV -= 0.5; }
      const yOf = (v) => topY + trackH - ((v - minV) / Math.max(0.1, maxV - minV)) * (trackH - 12);

      if (tIdx > 0) {
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '700 10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(tr.title, pad.l, topY - 4);
      }

      ctx.fillStyle = 'rgba(6, 10, 18, 0.48)';
      ctx.fillRect(pad.l, topY, plotW, trackH);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.strokeRect(pad.l, topY, plotW, trackH);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(tr.fmt(maxV), 4, topY + 12);
      ctx.fillText(tr.fmt(minV), 4, topY + trackH - 3);

      MODELS.forEach((m) => {
        const s = wr.series[m.key];
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        indices.forEach((origI, k) => {
          const x = xOfIdx(k);
          const y = yOf(s[tr.field][origI]);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      });
    });

    // Bifurcation Hour vertical marker
    const biOff = wr.bifurcation.offset;
    if (biOff < maxLen) {
      const biFrac = clamp(biOff / Math.max(1, maxLen - 1), 0, 1);
      const bx = pad.l + biFrac * plotW;
      ctx.save();
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(bx, pad.t);
      ctx.lineTo(bx, pad.t + totalPlotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fda4af';
      ctx.font = '700 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(`⚡ Ayrışma +${biOff}s`, clamp(bx + 4, pad.l + 4, w - 92), pad.t + 13);
      ctx.restore();
    }

    // Time ticks
    const tickEvery = Math.max(1, Math.floor(indices.length / 6));
    ctx.fillStyle = '#94a3b8';
    ctx.font = '9.5px Inter, sans-serif';
    indices.forEach((origI, k) => {
      if (k % tickEvery === 0) {
        const tStr = wr.times[origI] || '';
        ctx.fillText(is14d ? tStr.slice(5, 10) : tStr.slice(11, 16), xOfIdx(k) - 12, h - 6);
      }
    });

    const badge = document.getElementById('warroom-bifurcation-badge');
    const reason = document.getElementById('warroom-bifurcation-reason');
    if (badge) badge.textContent = `⚡ Ayrışma: +${wr.bifurcation.offset}s (${wr.bifurcation.time.slice(5, 16).replace('T', ' ')})`;
    if (reason) reason.textContent = wr.bifurcation.reason;

    const tipItems = indices.map((origI) => ({
      time: wr.times[origI],
      off: origI,
      ec: { t: wr.series.ecmwf.temps[origI], p: wr.series.ecmwf.pressures[origI], s: wr.series.ecmwf.cumSnow[origI] },
      gf: { t: wr.series.gfs.temps[origI], p: wr.series.gfs.pressures[origI], s: wr.series.gfs.cumSnow[origI] },
      ic: { t: wr.series.icon.temps[origI], p: wr.series.icon.pressures[origI], s: wr.series.icon.cumSnow[origI] }
    }));

    this._bindChartTooltip(canvas, tipItems, (x) =>
      `<strong>+${x.off}s (${x.time.slice(5, 16).replace('T', ' ')})</strong><br/>` +
      `<span style="color:#38bdf8">ECMWF:</span> ${this.fmtTemp(x.ec.t)} • ${x.ec.p} hPa • ${this.fmtDepth(x.ec.s)}<br/>` +
      `<span style="color:#fbbf24">GFS:</span> ${this.fmtTemp(x.gf.t)} • ${x.gf.p} hPa • ${this.fmtDepth(x.gf.s)}<br/>` +
      `<span style="color:#a78bfa">ICON:</span> ${this.fmtTemp(x.ic.t)} • ${x.ic.p} hPa • ${this.fmtDepth(x.ic.s)}`
    );
  }

  renderTimelineBookmarks(bookmarks, onJump) {
    const wrap = document.getElementById('timeline-bookmarks');
    if (!wrap || !Array.isArray(bookmarks)) return;
    wrap.innerHTML = bookmarks
      .map(
        (b) => `
        <button type="button" class="bookmark-pill" data-off="${b.offset}">
          <span>${b.label}</span>
          <small>+${b.offset}s (${b.detail})</small>
        </button>`
      )
      .join('');
    wrap.querySelectorAll('.bookmark-pill').forEach((btn) => {
      btn.addEventListener('click', () => onJump(Number(btn.dataset.off)));
    });
  }

  renderSentinelAlerts(evaluatedRules, onToggleRule, onJumpOffset) {
    const wrap = document.getElementById('sentinel-rules-wrap');
    const countEl = document.getElementById('sentinel-active-count');
    if (!wrap) return;

    const triggeredCount = evaluatedRules.filter((r) => r.triggered).length;
    if (countEl) {
      countEl.textContent = `${triggeredCount} Tetiklenen Alarm`;
      countEl.className = `status-pill ${triggeredCount > 0 ? 'pill-fallback' : 'pill-live'}`;
    }

    wrap.innerHTML = evaluatedRules
      .map((r) => {
        const rowCls = r.triggered ? (r.severity === 'danger' ? 'triggered-danger' : 'triggered-warn') : '';
        const canJump = r.triggered && r.firstOffset !== null && r.firstOffset <= 48;
        return `
        <div class="sentinel-row ${rowCls}">
          <div class="sentinel-left">
            <input type="checkbox" class="sentinel-toggle" data-id="${r.id}" ${r.enabled ? 'checked' : ''} />
            <div>
              <strong>${r.title}</strong>
              <span class="sentinel-formula">${r.formula}</span>
            </div>
          </div>
          <span class="sentinel-badge ${canJump ? 'clickable' : ''}" data-off="${canJump ? r.firstOffset : ''}">
            ${r.triggered ? `🚨 ${r.windowLabel} (${r.hitCount}s)` : r.windowLabel}
          </span>
        </div>`;
      })
      .join('');

    wrap.querySelectorAll('.sentinel-toggle').forEach((chk) => {
      chk.addEventListener('change', () => onToggleRule(chk.dataset.id, chk.checked));
    });
    wrap.querySelectorAll('.sentinel-badge.clickable').forEach((b) => {
      b.addEventListener('click', () => onJumpOffset(Number(b.dataset.off)));
    });
  }

  renderOperationsMatrix(matrixRows, activeName, onSelectLocation) {
    const tbody = document.getElementById('ops-matrix-tbody');
    if (!tbody) return;
    if (!matrixRows || matrixRows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="panel-sub">Veri yükleniyor...</td></tr>`;
      return;
    }

    tbody.innerHTML = matrixRows
      .map((row, idx) => {
        const rCls = row.riskPct >= 65 ? 'high' : row.riskPct >= 35 ? 'med' : 'low';
        const isActive = row.name === activeName;
        return `
        <tr class="matrix-row ${isActive ? 'active-loc' : ''}" data-idx="${idx}">
          <td><strong>${row.name}</strong> <small class="panel-sub">(${Math.round(row.elevation)}m)</small></td>
          <td>${this.fmtTemp(row.tempC)}</td>
          <td>${row.t850C.toFixed(1)}°C</td>
          <td>${row.phase}</td>
          <td>${this.fmtDepth(row.snow48hCm)}</td>
          <td><span class="risk-chip ${rCls}">%${row.riskPct}</span></td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('.matrix-row').forEach((tr) => {
      tr.addEventListener('click', () => {
        const r = matrixRows[Number(tr.dataset.idx)];
        if (r && onSelectLocation) onSelectLocation(r);
      });
    });
  }

  renderSynopticDelta(deltaText) {
    const el = document.getElementById('synoptic-delta-text');
    if (el && deltaText) el.textContent = deltaText;
  }

  renderModelsAndVerification(analysis, bundle) {
    const idx = analysis.nowIdx;
    const v = analysis.verification;
    const compBody = document.getElementById('model-compare-tbody');
    if (compBody) {
      const rows = MODELS.map((m) => {
        const md = bundle.models[m.key];
        const mStat = v.models.find((x) => x.id === m.key) || {};
        const bias = safeNum(mStat.meanBiasTempC, 0);
        const dynW = safeNum(mStat.dynamicWeight, m.weight);
        return `
          <tr>
            <td><strong>${m.label}</strong></td>
            <td>${this.fmtTemp(md.temperature_2m[idx] + analysis.ensemble.lapseOffsetC)}</td>
            <td>${this.fmtPrecip(md.precipitation[idx])}</td>
            <td>${md.temperature_850hPa[idx].toFixed(1)}°C</td>
            <td>${bias >= 0 ? '+' : ''}${bias.toFixed(2)}°C</td>
            <td><strong>%${Math.round(dynW * 100)}</strong> <small class="card-sub-meta">(RMSE ${mStat.rmseTempC ?? '--'}°)</small></td>
          </tr>`;
      }).join('');
      compBody.innerHTML = rows;
    }

    const verWrap = document.getElementById('verification-metrics-wrap');
    if (verWrap) {
      const srcTxt = v.source === 'previous-runs-hindcast' ? '48s Önceki Koşu Tutarlılığı' : 'Model Uzlaşı Sapması';
      verWrap.innerHTML = `
        <div class="ver-summary">
          <div class="ver-box"><span>Ensemble MAE (${srcTxt})</span><strong>${v.ensemble.maeTempC}°C</strong></div>
          <div class="ver-box"><span>NWP İç Tutarlılık Sapması</span><strong>${v.ensemble.rmseTempC}°C</strong></div>
          <div class="ver-box"><span>Yağış/Kar Tutarlılığı</span><strong>%${v.ensemble.precipHitPct}</strong></div>
        </div>
        <div class="ver-models">
          ${v.models
            .map(
              (m) => `
            <div class="ver-row">
              <span>${m.label}</span>
              <span>Bias: <b>${m.meanBiasTempC >= 0 ? '+' : ''}${m.meanBiasTempC}°C</b></span>
              <span>RMSE: <b>${m.rmseTempC}°C</b></span>
              <span>Ağırlık: <b>%${Math.round(m.dynamicWeight * 100)}</b></span>
            </div>`
            )
            .join('')}
        </div>
      `;
    }
  }

  renderHistoricalAnalog(analog) {
    const wrap = document.getElementById('historical-analog-wrap');
    if (!wrap || !analog) return;
    const b = analog.bestMatch;
    wrap.innerHTML = `
      <div class="analog-hero">
        <div>
          <span class="analog-tag">${analog.sourceMode === 'live-archive' ? '10 Yıllık Canlı Arşiv Tarandı' : 'Deterministik İklim İkizi'}</span>
          <h4>En Benzer Tarihsel Sistem: ${b.date}</h4>
        </div>
        <div class="analog-sim-badge">%${b.similarityPct} Kosinüs Benzerliği</div>
      </div>
      <p class="analog-outcome">${b.outcome}</p>
      <div class="analog-stats">
        <span>Ort. Sıcaklık: <b>${this.fmtTemp(b.tempMean)}</b></span>
        <span>Min / Maks: <b>${this.fmtTemp(b.tempMin)} / ${this.fmtTemp(b.tempMax)}</b></span>
        <span>Günlük Yağış: <b>${this.fmtPrecip(b.precipSum)}</b></span>
        <span>Basınç: <b>${b.pressureMean} hPa</b></span>
      </div>
      <div class="analog-list">
        ${analog.topMatches
          .map((m) => `<span class="analog-chip">${m.date} (%${m.similarityPct} • ${this.fmtTemp(m.tempMean)})</span>`)
          .join('')}
      </div>
    `;
  }

  async exportReport(format, analysis, routeReport, analog) {
    const ts = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    let content = '';
    let mime = 'application/json';
    let ext = 'json';

    if (format === 'csv') {
      mime = 'text/csv;charset=utf-8';
      ext = 'csv';
      const header = 'time,temp_c,wet_bulb_c,precip_mm,phase,slr,new_snow_cm,net_snow_cm,albedo_adj_temp_c,black_ice_risk_pct,wind_kmh,pressure_hpa,agreement_pct\n';
      const lines = [];
      for (let i = analysis.nowIdx; i < Math.min(analysis.simRows.length, analysis.nowIdx + 72); i++) {
        const r = analysis.simRows[i];
        lines.push([
          r.time,
          analysis.ensemble.temperature_2m[i],
          r.wetBulbC,
          r.precipMm,
          `"${r.phase}"`,
          r.slr,
          r.newSnowCm,
          r.netSnowDepthCm,
          r.albedoFrost.adjustedTempC,
          r.blackIce.riskScore,
          analysis.ensemble.wind_speed_10m[i].toFixed(1),
          analysis.ensemble.surface_pressure[i].toFixed(1),
          analysis.ensemble.agreementPct[i]
        ].join(','));
      }
      content = header + lines.join('\n');
    } else {
      content = JSON.stringify({
        exportedAt: new Date().toISOString(),
        location: analysis.locationName,
        elevationM: analysis.ensemble.targetElevation,
        summary: analysis.summary,
        briefing: analysis.briefingText,
        sounding: analysis.sounding,
        historicalAnalog: analog,
        routeReport,
        hourly72h: analysis.simRows.slice(analysis.nowIdx, analysis.nowIdx + 72)
      }, null, 2);
    }

    await exportAndShareNativeOrWeb(`atmos-komuta-${ts}.${ext}`, mime, content);
  }
}

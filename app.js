/**
 * @file app.js
 * Main application orchestrator for ATMOS-CMD.
 */

import {
  PRESET_LOCATIONS,
  fetchMultiModelWeather,
  fetchNearestMetar,
  searchLocations,
  clamp
} from './services/weatherService.js';
import { weatherFusionService } from './services/weatherFusionService.js';
import {
  buildGeminiStructuredPayload,
  synthesizeActionAdvice,
  generateGeminiActionSummary,
  getSavedGeminiApiKey,
  setSavedGeminiApiKey
} from './services/geminiAdvisorService.js';
import { pluginRegistry } from './plugins/pluginRegistry.js';
import { AirQualityPlugin } from './plugins/AirQualityPlugin.js';
import { AstronomyPlugin } from './plugins/AstronomyPlugin.js';
import { SmartCommutePlugin } from './plugins/SmartCommutePlugin.js';
import {
  runAIForecastAnalysis,
  SENTINEL_PRESET_RULES,
  evaluateSentinelRules
} from './engine/aiForecaster.js';
import { findHistoricalClimateTwin } from './engine/historicalAnalog.js';
import { analyzeRouteMeteorology } from './engine/routeMeteorology.js';
import { computeCelestialState } from './engine/atmosphericPhysics.js';
import { AtmosphereRenderer } from './visuals/AtmosphereRenderer.js';
import { ThreeAtmosphereScene } from './visuals/ThreeAtmosphereScene.js';
import { ThreeWeatherGlobe } from './visuals/ThreeWeatherGlobe.js';
import { resolveQualityPreset, QUALITY_PRESETS } from './services/qualityProfile.js';
import { WindyRadarMap } from './visuals/WindyRadarMap.js';
import { WhatIfSimulator } from './components/WhatIfSimulator.js';
import { DashboardUI, hideAllChartTooltips } from './ui/dashboard.js';
import {
  isNativeAndroid,
  getNativeOrWebPosition,
  registerAndroidBackButton,
  initBarometerSensor,
  hideNativeSplash,
  updateNativeWidget,
  syncNativeLocation,
  getNativeApkVersionInfo,
  confirmNativeBootSuccess,
  isIgnoringBatteryOptimizations,
  requestBatteryOptimizationExemption
} from './services/nativeBridge.js';
import {
  getAppState,
  setAppState,
  hydrateAppStateFromIdb
} from './services/appState.js';
import {
  checkForOTAUpdate,
  applyOTAUpdate,
  getCurrentBuildNumber,
  getCurrentVersionString,
  getLastRemoteOtaMeta
} from './services/otaUpdater.js';

const SAVED_CITIES_KEY = 'atmos_liquid_saved_cities_v1';

function loadInitialSavedCities() {
  try {
    const raw = localStorage.getItem(SAVED_CITIES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return PRESET_LOCATIONS.slice(0, 6).map((p) => ({
    name: p.name,
    latitude: p.latitude,
    longitude: p.longitude,
    elevation: p.elevation
  }));
}

const initialUnifiedState = getAppState();
const state = {
  location: {
    latitude: initialUnifiedState.lat,
    longitude: initialUnifiedState.lon,
    name: initialUnifiedState.cityName,
    elevation: initialUnifiedState.elevation
  },
  customElevation: null,
  bundle: null,
  analysis: null,
  routeReport: null,
  routeContext: null,
  routeOrigin: { lat: PRESET_LOCATIONS[0].latitude, lon: PRESET_LOCATIONS[0].longitude, name: PRESET_LOCATIONS[0].name },
  routeDest: { lat: PRESET_LOCATIONS[1].latitude, lon: PRESET_LOCATIONS[1].longitude, name: PRESET_LOCATIONS[1].name },
  routeIndex: 0,
  routeDepartureMs: Date.now(),
  routeVehicle: 'car',
  analog: null,
  timelineOffset: 0,
  timelinePlaying: false,
  timelineTimer: null,
  ecoPaused: false,
  activeTab: 'overview',
  savedCities: loadInitialSavedCities(),
  sentinelRules: SENTINEL_PRESET_RULES.map((r) => ({ ...r, thresholds: { ...r.thresholds } })),
  matrixRows: [],
  prevLocationSnap: null,
  whatIfModified: false,
  dirtyTabs: { overview: true, radar: true, atmosphere: true, route: true },
  dirtyAnalog: true,
  dirtyMatrix: true,
  dirtyRoute: true,
  experienceMode: initialUnifiedState.experienceMode || 'standard',
  metarObs: null,
  loadingExpert: false,
  bootConfirmed: false
};

function safeRun(label, fn) {
  try {
    return fn();
  } catch (err) {
    console.warn(`[Atmos Isolation] ${label} failed:`, err);
    return undefined;
  }
}

function tryConfirmBootSuccess() {
  if (state.bootConfirmed) return;
  const heroTemp = document.getElementById('hero-temp')?.textContent?.trim() || '';
  if (heroTemp && !heroTemp.includes('--')) {
    state.bootConfirmed = true;
    confirmNativeBootSuccess();
  }
}

function hideLaunchSplashWhenReady(fromCache = false) {
  const splash = document.getElementById('atmos-launch-splash');
  if (!splash || splash.dataset.dismissed === '1') return;
  const startMs = typeof window.__atmosSplashStart === 'number' ? window.__atmosSplashStart : 0;
  const elapsed = performance.now() - startMs;
  // Close within 500ms if loaded from cache; otherwise close immediately capped at <= 1800ms cold boot
  const targetMinMs = fromCache ? Math.min(200, Math.max(0, 260 - elapsed)) : 0;
  const fadeMs = fromCache ? 220 : 320;
  splash.style.transition = `opacity ${fadeMs}ms ease`;

  setTimeout(() => {
    if (splash.dataset.dismissed === '1') return;
    splash.dataset.dismissed = '1';
    splash.style.opacity = '0';
    splash.style.pointerEvents = 'none';
    hideNativeSplash(fadeMs);
    setTimeout(() => {
      splash.style.display = 'none';
    }, fadeMs + 20);
  }, targetMinMs);
}

function syncAndroidHomeWidget() {
  if (!state.analysis || !state.location) return;
  const a = state.analysis;
  const idx = a.nowIdx;
  const tempC = a.curSnap?.temperature_2m ?? 0;
  const cloud = a.ensemble?.cloud_cover?.[idx] ?? 0;
  const phase = a.curSim?.phase && a.curSim.phase !== 'Yağış Yok'
    ? a.curSim.phase
    : cloud >= 75 ? 'Çok Bulutlu' : cloud >= 30 ? 'Parçalı Bulutlu' : 'Açık Gökyüzü';
  const pop = Math.round(a.ensemble?.precipProbPct?.[idx] ?? 0);
  const nowStr = new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

  updateNativeWidget({
    city: state.location.name,
    temp: `${ui.fmtTemp(tempC, false)}°`,
    condition: phase,
    precip: `Yağış: %${pop}`,
    updatedTime: nowStr,
    lat: state.location.latitude,
    lon: state.location.longitude
  });
}

function updateSimulationBanner() {
  const banner = document.getElementById('sim-active-banner');
  if (!banner) return;
  const trueElev = Math.round(state.bundle?.elevation ?? 0);
  const elevChanged = state.customElevation !== null && Math.abs(Math.round(state.customElevation) - trueElev) >= 15;
  const simActive = Boolean(state.whatIfModified || elevChanged);
  banner.classList.toggle('hidden', !simActive);
}

function pushModalHistory(modalId) {
  try {
    if (window.history?.state?.atmosModal !== modalId) {
      window.history.pushState({ atmosModal: modalId }, '');
    }
  } catch {
    // Ignore history API blocks on restricted schemes
  }
}

function closeTopOverlayFromBack() {
  const layerPop = document.getElementById('map-layer-popover');
  if (layerPop && !layerPop.classList.contains('hidden')) {
    layerPop.classList.add('hidden');
    return true;
  }
  const toolsPop = document.getElementById('tools-popover');
  if (toolsPop?.classList.contains('open')) {
    toolsPop.classList.remove('open');
    return true;
  }
  const exportPop = document.getElementById('export-popover');
  if (exportPop?.classList.contains('open')) {
    exportPop.classList.remove('open');
    return true;
  }
  const ptCard = document.getElementById('map-point-card');
  if (ptCard?.classList.contains('open')) {
    ui.renderMapPointCard(null);
    if (radarMap) radarMap.inspectedPoint = null;
    return true;
  }
  const fSheet = document.getElementById('forecast-sheet');
  if (fSheet?.classList.contains('open')) {
    setForecastSheetOpen(false);
    return true;
  }
  const wiDrawer = document.getElementById('whatif-drawer');
  if (wiDrawer?.classList.contains('open')) {
    wiDrawer.classList.remove('open');
    wiDrawer.setAttribute('aria-hidden', 'true');
    return true;
  }
  const diagModal = document.getElementById('diag-modal');
  if (diagModal?.classList.contains('open')) {
    diagModal.classList.remove('open');
    diagModal.setAttribute('aria-hidden', 'true');
    return true;
  }
  const geminiModal = document.getElementById('gemini-key-modal');
  if (geminiModal?.classList.contains('open')) {
    geminiModal.classList.remove('open');
    geminiModal.setAttribute('aria-hidden', 'true');
    return true;
  }
  const citiesDrawer = document.getElementById('cities-drawer');
  if (citiesDrawer?.classList.contains('open')) {
    citiesDrawer.classList.remove('open');
    citiesDrawer.setAttribute('aria-hidden', 'true');
    return true;
  }
  return false;
}

const ui = new DashboardUI();
let atmosphere = null;
let radarMap = null;
let weatherGlobe = null;
let radarViewMode = 'map';
let whatIf = null;

// Register v2.0 Built-in Modular Plugins
pluginRegistry
  .register(AirQualityPlugin)
  .register(AstronomyPlugin)
  .register(SmartCommutePlugin);
if (typeof window !== 'undefined') {
  window.__ATMOS_PLUGINS__ = pluginRegistry;
}

function formatSafeMarkdown(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function formatLocalDateTimeInput(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function updateMapLegend(layer) {
  const titleEl = document.getElementById('map-legend-title');
  const rangeEl = document.getElementById('map-legend-range');
  const gradEl = document.getElementById('map-legend-gradient');
  if (!titleEl || !rangeEl) return;
  const lvl = radarMap ? radarMap.windLevel : '10m';
  const windTitle = lvl === '500hPa' ? '500 hPa Jet (km/sa)' : lvl === '850hPa' ? '850 hPa Rüzgar (km/sa)' : '10m Rüzgar (km/sa)';
  const windRange = lvl === '500hPa' ? '0 → 160+' : lvl === '850hPa' ? '0 → 100+' : '0 → 60+';
  const map = {
    radar: ['RainViewer dBZ / Yağış', 'Hafif → Sağanak → Dolu', 'linear-gradient(90deg, #38bdf8, #34d399, #facc15, #f97316, #d946ef)'],
    wind: [windTitle, windRange, 'linear-gradient(90deg, #38bdf8, #34d399, #facc15, #f43f5e)'],
    snow: ['Kar Örtüsü (cm)', '0.5 → 50+', 'linear-gradient(90deg, #93c5fd, #e0f2fe, #ffffff)'],
    temp: ['Sıcaklık (°C)', '-15° → +30°', 'linear-gradient(90deg, #4f46e5, #38bdf8, #10b981, #facc15, #ef4444)']
  };
  const [t, r, g] = map[layer] || map.radar;
  titleEl.textContent = t;
  rangeEl.textContent = r;
  if (gradEl && g) gradEl.style.background = g;
}

function jumpToTimelineOffset(offset) {
  const clamped = clamp(offset, -6, 48);
  state.timelineOffset = clamped;
  const slider = document.getElementById('timeline-slider');
  if (slider) slider.value = String(clamped);
  syncVisualsAtOffset(clamped);
}

function renderSentinelPanel() {
  if (!state.analysis) return;
  const evaluated = evaluateSentinelRules(state.analysis, state.sentinelRules);
  ui.renderSentinelAlerts(
    evaluated,
    (ruleId, enabled) => {
      const target = state.sentinelRules.find((r) => r.id === ruleId);
      if (target) target.enabled = enabled;
      renderSentinelPanel();
    },
    (off) => jumpToTimelineOffset(off)
  );
}

function updateSynopticDeltaDisplay(idx, isLocationChange = false) {
  if (!state.analysis) return;
  const ens = state.analysis.ensemble;
  const sim = state.analysis.simRows[idx] || state.analysis.curSim;
  const curT = Number.isFinite(Number(ens.temperature_2m?.[idx])) ? Number(ens.temperature_2m[idx]) : 0;
  const curP = Number.isFinite(Number(ens.surface_pressure?.[idx])) ? Number(ens.surface_pressure[idx]) : 1013;
  const curPhase = sim.phase || 'Bilinmiyor';

  if (isLocationChange && state.prevLocationSnap && state.prevLocationSnap.name !== state.location.name) {
    const prev = state.prevLocationSnap;
    const prevTemp = Number.isFinite(Number(prev.tempC)) ? Number(prev.tempC) : curT;
    const prevPress = Number.isFinite(Number(prev.pressureHpa)) ? Number(prev.pressureHpa) : curP;
    const dT = curT - prevTemp;
    const dP = curP - prevPress;
    const tStr = `${dT >= 0 ? '+' : ''}${dT.toFixed(1)}°C ${dT < 0 ? 'daha soğuk' : 'daha sıcak'}`;
    const pStr = `${dP >= 0 ? '+' : ''}${dP.toFixed(1)} hPa`;
    const phaseTxt = prev.phase === curPhase ? `faz ${curPhase}` : `faz ${prev.phase} → ${curPhase}`;
    ui.renderSynopticDelta(`Konum farkı (${prev.name} → ${state.location.name}): ${tStr}, ${pStr} basınç farkı, ${phaseTxt}`);
    return;
  }

  const prevIdx = Math.max(0, idx - 1);
  const prevT = Number.isFinite(Number(ens.temperature_2m?.[prevIdx])) ? Number(ens.temperature_2m[prevIdx]) : curT;
  const prevP = Number.isFinite(Number(ens.surface_pressure?.[prevIdx])) ? Number(ens.surface_pressure[prevIdx]) : curP;
  const prevPhase = state.analysis.simRows[prevIdx]?.phase || curPhase;
  const dT = curT - prevT;
  const dP = curP - prevP;
  const tWord = dT <= -0.15 ? 'soğuma' : dT >= 0.15 ? 'ısınma' : 'sabit';
  const pWord = dP <= -0.2 ? 'basınç düşüşü' : dP >= 0.2 ? 'basınç artışı' : 'dengeli basınç';
  const phaseTxt = prevPhase === curPhase ? `faz ${curPhase}` : `faz ${prevPhase} → ${curPhase}'a döndü`;
  ui.renderSynopticDelta(
    `Önceki saate göre: ${dT >= 0 ? '+' : ''}${dT.toFixed(1)}°C ${tWord}, ${dP >= 0 ? '+' : ''}${dP.toFixed(1)} hPa ${pWord}, ${phaseTxt}`
  );
}

function syncVisualsAtOffset(offset) {
  if (!state.analysis || !state.bundle) return;
  const idx = clamp(state.analysis.nowIdx + offset, 0, state.analysis.ensemble.times.length - 1);
  const ens = state.analysis.ensemble;
  const sim = state.analysis.simRows[idx] || state.analysis.curSim;
  const cel = computeCelestialState(ens.times[idx], state.bundle.latitude, state.bundle.longitude);

  safeRun('headerMetricsImmediate', () => ui.renderHeaderMetrics(state.analysis, state.bundle, offset));

  // Instant structured Gemini advice + plugin sync on timeline scrub
  safeRun('geminiActionImmediate', () => {
    const payload = buildGeminiStructuredPayload(state.analysis, state.bundle, offset);
    const advice = synthesizeActionAdvice(payload);
    ui.renderGeminiHeroSummary(advice);
  });
  safeRun('pluginsRenderImmediate', () => {
    const pContainer = document.getElementById('plugins-container');
    if (pContainer) {
      pluginRegistry.renderAll(pContainer, { analysis: state.analysis, bundle: state.bundle, offset, ui });
    }
    const cntEl = document.getElementById('plugins-active-count');
    if (cntEl) {
      const enabledCount = pluginRegistry.listPlugins().filter((p) => p.enabled).length;
      cntEl.textContent = `${enabledCount} Eklenti Aktif`;
    }
  });

  // Highlight active hour card
  safeRun('hourCardHighlight', () => {
    document.querySelectorAll('.hour-card').forEach((el) => {
      el.classList.toggle('active', Number(el.dataset.off) === offset);
    });
  });

  if (atmosphere) {
    safeRun('atmosphereUpdate', () => {
      atmosphere.updateState({
        sunAltDeg: cel.sunAltDeg,
        sunAzDeg: cel.sunAzDeg,
        moonAltDeg: cel.moonAltDeg,
        phaseFrac: cel.phaseFrac,
        cloudLow: ens.cloud_cover_low[idx],
        cloudMid: ens.cloud_cover_mid[idx],
        cloudHigh: ens.cloud_cover_high[idx],
        windKmh: ens.wind_speed_10m[idx],
        windDirDeg: ens.wind_direction_10m[idx],
        precipMm: ens.precipitation[idx],
        snowFraction: sim.snowFraction ?? 0,
        crystalType: sim.crystalMorphology?.type || '',
        netSnowDepthCm: sim.netSnowDepthCm ?? 0,
        visibilityM: ens.visibility[idx],
        cape: ens.cape[idx],
        tempC: ens.temperature_2m[idx],
        elevationM: ens.targetElevation,
        inversion: state.analysis.sounding.surfaceInversion
      });
    });
  }

  if (radarMap) {
    safeRun('radarUpdateWeatherField', () => {
      radarMap.updateWeatherField({
        tempC: ens.temperature_2m[idx],
        windKmh: ens.wind_speed_10m[idx],
        windDirDeg: ens.wind_direction_10m[idx],
        wind850Kmh: ens.wind_speed_850hPa[idx],
        wind850DirDeg: ens.wind_direction_850hPa?.[idx] ?? ((ens.wind_direction_10m[idx] + 22) % 360),
        wind500Kmh: ens.wind_speed_500hPa?.[idx] ?? (ens.wind_speed_850hPa[idx] * 1.6),
        wind500DirDeg: ens.wind_direction_500hPa?.[idx] ?? ((ens.wind_direction_10m[idx] + 42) % 360),
        precipMm: ens.precipitation[idx],
        snowDepthCm: sim.netSnowDepthCm ?? 0,
        snowFraction: sim.snowFraction ?? 0,
        pressureHpa: ens.surface_pressure[idx],
        hourOffset: offset
      });
      ui.renderRainViewerBar(radarMap.rvMeta, radarMap.activeRadarFrameIdx, radarMap.activeLayer, offset);
    });
  }

  if (weatherGlobe) {
    safeRun('globeUpdate', () => {
      weatherGlobe.updateWeatherData({
        lat: state.location.latitude,
        lon: state.location.longitude,
        cityName: state.location.name,
        tempC: ens.temperature_2m[idx],
        windKmh: ens.wind_speed_10m[idx],
        windDirDeg: ens.wind_direction_10m[idx],
        cloudPct: ens.cloud_cover[idx],
        precipMm: ens.precipitation[idx]
      });
    });
  }

  safeRun('synopticDelta', () => updateSynopticDeltaDisplay(idx, false));

  const lbl = document.getElementById('timeline-label');
  if (lbl) {
    const sign = offset > 0 ? `+${offset}s` : `${offset}s`;
    const modeTag = offset <= 0 ? 'Canlı Radar Gözlemi (RainViewer)' : 'Model Yağış & Rüzgar Tahmini';
    lbl.textContent = `${modeTag} • ${ens.times[idx].slice(5, 16).replace('T', ' ')} (${sign})`;
  }
}

function renderAllSections() {
  if (!state.analysis || !state.bundle) return;
  state.dirtyTabs = { overview: true, radar: true, atmosphere: true, route: true };
  safeRun('syncVisualsAtOffset', () => syncVisualsAtOffset(state.timelineOffset));
  safeRun('renderModelsAndVerification', () => ui.renderModelsAndVerification(state.analysis, state.bundle));
  if (whatIf) safeRun('whatIfSync', () => whatIf.syncFromAnalysis(state.analysis));
  renderActiveTabCanvases();
}

function previewAtmosphereAtOffset(offset) {
  if (!state.analysis || !state.bundle || !atmosphere) return;
  const idx = clamp(state.analysis.nowIdx + offset, 0, state.analysis.ensemble.times.length - 1);
  const ens = state.analysis.ensemble;
  const sim = state.analysis.simRows[idx] || state.analysis.curSim;
  const cel = computeCelestialState(ens.times[idx], state.bundle.latitude, state.bundle.longitude);
  atmosphere.updateState({
    sunAltDeg: cel.sunAltDeg,
    sunAzDeg: cel.sunAzDeg,
    moonAltDeg: cel.moonAltDeg,
    phaseFrac: cel.phaseFrac,
    cloudLow: ens.cloud_cover_low[idx],
    cloudMid: ens.cloud_cover_mid[idx],
    cloudHigh: ens.cloud_cover_high[idx],
    windKmh: ens.wind_speed_10m[idx],
    windDirDeg: ens.wind_direction_10m[idx],
    precipMm: ens.precipitation[idx],
    snowFraction: sim.snowFraction ?? 0,
    crystalType: sim.crystalMorphology?.type || '',
    netSnowDepthCm: sim.netSnowDepthCm ?? 0,
    visibilityM: ens.visibility[idx],
    cape: ens.cape[idx],
    tempC: ens.temperature_2m[idx],
    elevationM: ens.targetElevation,
    inversion: state.analysis.sounding.surfaceInversion
  });
}

function renderActiveTabCanvases() {
  if (!state.analysis) return;
  const tab = state.activeTab;

  if (tab === 'overview') {
    safeRun('renderHeaderMetrics', () => ui.renderHeaderMetrics(state.analysis, state.bundle, state.timelineOffset));
    if (state.dirtyTabs.overview) {
      safeRun('hourlyAndDailyStrips', () => {
        ui.renderHourlyAndDailyStrips(
          state.analysis,
          state.timelineOffset,
          (off) => {
            state.timelineOffset = off;
            const slider = document.getElementById('timeline-slider');
            if (slider) slider.value = String(off);
            syncVisualsAtOffset(off);
          },
          (hoverOff) => previewAtmosphereAtOffset(hoverOff)
        );
      });
      safeRun('atmosphereGauges', () => ui.renderAtmosphereGauges(state.analysis, state.bundle));
      safeRun('snowAndBriefing', () => ui.renderSnowAndBriefing(state.analysis));
      safeRun('sectorTelemetry', () => ui.renderSectorTelemetry(state.analysis));
      safeRun('celestialDome', () => ui.renderCelestialDome(state.analysis));
      state.dirtyTabs.overview = false;
    }
    safeRun('nowcast60m', () => ui.renderNowcast60m(state.analysis, state.timelineOffset));
    safeRun('hourlyScrubCanvas', () =>
      ui.renderHourlyScrubCanvas(
        state.analysis,
        state.timelineOffset,
        (off) => jumpToTimelineOffset(off),
        (hoverOff) => previewAtmosphereAtOffset(hoverOff)
      )
    );
  } else if (tab === 'radar') {
    if (state.dirtyTabs.radar) {
      safeRun('timelineBookmarks', () => ui.renderTimelineBookmarks(state.analysis.criticalBookmarks, (off) => jumpToTimelineOffset(off)));
      state.dirtyTabs.radar = false;
    }
    if (radarMap && radarViewMode === 'map') safeRun('radarResize', () => radarMap.resize());
    if (weatherGlobe && radarViewMode === 'globe') safeRun('globeResize', () => weatherGlobe.resize());
  } else if (tab === 'atmosphere') {
    if (state.experienceMode === 'standard') {
      safeRun('standardAtmosphereCards', () => ui.renderStandardAtmosphereCards(state.analysis, state.bundle));
    } else {
      ensureExpertBundleLoaded();
      if (state.dirtyTabs.atmosphere) {
        safeRun('verticalSounding', () => ui.renderVerticalSounding(state.analysis));
        safeRun('snowAndPrecipChart', () => ui.renderSnowAndPrecipChart(state.analysis));
        safeRun('warRoomChart', () => ui.renderWarRoomChart(state.analysis));
        safeRun('tempEnsembleChart', () => ui.renderTempEnsembleChart(state.analysis));
        safeRun('windRose', () => ui.renderWindRose(state.analysis));
        safeRun('pressureHumidityChart', () => ui.renderPressureHumidityChart(state.analysis));
        if (state.analog) safeRun('historicalAnalog', () => ui.renderHistoricalAnalog(state.analog));
        state.dirtyTabs.atmosphere = false;
      }
      if (state.dirtyAnalog) {
        loadAnalogForCurrentLocation().catch((e) => console.warn('[Atmos Isolation] analog:', e));
      }
    }
  } else if (tab === 'route') {
    if (state.dirtyTabs.route) {
      safeRun('sentinelPanel', () => renderSentinelPanel());
      if (state.matrixRows.length > 0) {
        safeRun('opsMatrix', () => {
          ui.renderOperationsMatrix(state.matrixRows, state.location.name, (r) =>
            loadLocation(r.latitude, r.longitude, r.name, r.elevation)
          );
        });
      }
      if (state.routeReport) {
        safeRun('routeProfile', () => {
          ui.renderRouteProfile(state.routeReport, {
            onSelectAlternative: (altIdx) => runRouteAnalysis(state.routeOrigin, state.routeDest, { routeIndex: altIdx }),
            onApplyRecommendedDeparture: (depMs) => {
              state.routeDepartureMs = depMs;
              const dtInp = document.getElementById('route-departure-input');
              if (dtInp) dtInp.value = formatLocalDateTimeInput(depMs);
              runRouteAnalysis(state.routeOrigin, state.routeDest);
            }
          });
        });
      }
      state.dirtyTabs.route = false;
    }
    if (state.dirtyMatrix) {
      refreshOperationsMatrix().catch((e) => console.warn('[Atmos Isolation] matrix:', e));
    }
    if (state.dirtyRoute) {
      runRouteAnalysis(state.routeOrigin, state.routeDest).catch((e) => console.warn('[Atmos Isolation] route:', e));
    }
  }
}

function setForecastSheetOpen(open) {
  const sheet = document.getElementById('forecast-sheet');
  if (!sheet) return;
  if (open) {
    sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (state.analysis) {
      requestAnimationFrame(() => renderActiveTabCanvases());
    }
  }
}

function switchTab(tabName) {
  hideAllChartTooltips();
  state.activeTab = tabName || 'overview';
  if (state.activeTab !== 'overview') {
    setForecastSheetOpen(false);
  }
  const toggleBtn = document.getElementById('forecast-sheet-toggle');
  if (toggleBtn) {
    toggleBtn.classList.toggle('hidden', state.activeTab !== 'overview');
  }
  document.querySelectorAll('.seg-tab').forEach((btn) => {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${state.activeTab}`);
  });
  if (radarMap) {
    radarMap.setTabActive(state.activeTab === 'radar' && radarViewMode === 'map');
  }
  if (weatherGlobe) {
    weatherGlobe.setActive(state.activeTab === 'radar' && radarViewMode === 'globe');
  }
  if (atmosphere && typeof atmosphere.setCameraPreset === 'function') {
    atmosphere.setCameraPreset(state.activeTab);
  }
  requestAnimationFrame(() => {
    renderActiveTabCanvases();
    if (state.activeTab === 'route' && ui?._routeMiniMap) {
      ui._routeMiniMap.invalidateSize({ animate: false });
      setTimeout(() => ui?._routeMiniMap?.invalidateSize({ animate: false }), 160);
    }
  });
}

async function refreshSavedCitiesDrawer() {
  const settled = await Promise.allSettled(
    state.savedCities.map(async (c) => {
      const b = await fetchMultiModelWeather(c.latitude, c.longitude, { elevationHint: c.elevation, mode: 'standard' });
      const a = runAIForecastAnalysis(b, c.name, c.elevation ?? null);
      const end24 = Math.min(a.ensemble.times.length, a.nowIdx + 24);
      const temps24 = a.ensemble.temperature_2m.slice(a.nowIdx, end24);
      return {
        ...c,
        elevation: a.ensemble.targetElevation,
        tempC: a.curSnap.temperature_2m,
        hiC: temps24.length ? Math.max(...temps24) : a.curSnap.temperature_2m,
        loC: temps24.length ? Math.min(...temps24) : a.curSnap.temperature_2m,
        phase: a.curSim.phase,
        cloudPct: a.curSnap.cloud_cover,
        sunAltDeg: a.celestial.sunAltDeg,
        timeLabel: a.curSnap.time.slice(11, 16)
      };
    })
  );
  const cards = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  ui.renderSavedCitiesCards(cards, state.location.name, (c) => {
    const drawer = document.getElementById('cities-drawer');
    if (drawer) {
      drawer.classList.remove('open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    loadLocation(c.latitude, c.longitude, c.name, c.elevation);
  });
}

async function refreshOperationsMatrix() {
  state.dirtyMatrix = false;
  const matrixNames = ['İstanbul', 'Ankara', 'Bolu Dağı Geçidi', 'Erzurum', 'Uludağ (Bursa)', 'Antalya'];
  const targets = matrixNames
    .map((n) => PRESET_LOCATIONS.find((p) => p.name === n))
    .filter(Boolean);

  if (state.location && !targets.some((t) => t.name === state.location.name)) {
    targets.push({
      name: state.location.name,
      latitude: state.location.latitude,
      longitude: state.location.longitude,
      elevation: state.analysis?.ensemble?.targetElevation ?? state.bundle?.elevation ?? 100
    });
  }

  const settled = await Promise.allSettled(
    targets.map(async (loc) => {
      const bundle = await fetchMultiModelWeather(loc.latitude, loc.longitude, { elevationHint: loc.elevation });
      const analysis = runAIForecastAnalysis(bundle, loc.name, loc.elevation ?? null);
      return {
        name: loc.name,
        latitude: loc.latitude,
        longitude: loc.longitude,
        elevation: analysis.ensemble.targetElevation,
        tempC: analysis.curSnap.temperature_2m,
        t850C: analysis.curSnap.temperature_850hPa,
        phase: analysis.curSim.phase,
        snow48hCm: analysis.summary.expectedSnowCm,
        riskPct: analysis.summary.transportRiskPct
      };
    })
  );

  state.matrixRows = settled
    .filter((r) => r.status === 'fulfilled')
    .map((r) => r.value);

  ui.renderOperationsMatrix(state.matrixRows, state.location.name, (r) =>
    loadLocation(r.latitude, r.longitude, r.name, r.elevation)
  );
}

async function loadAnalogForCurrentLocation() {
  if (!state.analysis || !state.location) return;
  state.dirtyAnalog = false;
  const analogWrap = document.getElementById('historical-analog-wrap');
  if (analogWrap) {
    analogWrap.innerHTML = `<p class="panel-sub">Son 10 yılın aynı takvim penceresi kosinüs benzerliğiyle taranıyor...</p>`;
  }
  const analog = await findHistoricalClimateTwin(
    state.location.latitude,
    state.location.longitude,
    state.location.name,
    state.analysis.ensemble,
    state.analysis.nowIdx
  );
  state.analog = analog;
  ui.renderHistoricalAnalog(analog);
}

async function ensureExpertBundleLoaded() {
  if (!state.location || state.bundle?.detailLevel === 'expert' || state.loadingExpert) return;
  state.loadingExpert = true;
  const lat = state.location.latitude;
  const lon = state.location.longitude;
  try {
    const expertBundle = await fetchMultiModelWeather(lat, lon, {
      mode: 'expert',
      elevationHint: state.customElevation ?? state.bundle?.elevation ?? null
    });
    if (state.location.latitude === lat && state.location.longitude === lon && expertBundle) {
      state.bundle = expertBundle;
      state.analysis = runAIForecastAnalysis(expertBundle, state.location.name, state.customElevation);
      renderAllSections();
      syncAndroidHomeWidget();
      if (state.activeTab === 'atmosphere' && state.dirtyAnalog) {
        loadAnalogForCurrentLocation();
      }
    }
  } finally {
    state.loadingExpert = false;
  }
}

async function loadLocation(lat, lon, name = null, elevationHint = null) {
  if (state.analysis) {
    state.prevLocationSnap = {
      name: state.location.name,
      tempC: state.analysis.curSnap.temperature_2m,
      pressureHpa: state.analysis.curSnap.surface_pressure,
      phase: state.analysis.curSim.phase
    };
  }

  state.location = {
    latitude: lat,
    longitude: lon,
    name: name || `${Number(lat).toFixed(2)}°K, ${Number(lon).toFixed(2)}°D`
  };
  // Immediately update Hero city title & coords so screen never lingers on static HTML skeleton
  const heroTitleEl = document.getElementById('hero-location-title');
  if (heroTitleEl) heroTitleEl.textContent = state.location.name;
  const heroCoordsEl = document.getElementById('hero-coords');
  if (heroCoordsEl) {
    const elevLbl = Number.isFinite(Number(elevationHint)) ? `${Math.round(Number(elevationHint))} m` : '-- m';
    heroCoordsEl.textContent = `${Number(lat).toFixed(3)}°K, ${Number(lon).toFixed(3)}°D • Rakım: ${elevLbl}`;
  }
  setAppState({
    lat,
    lon,
    cityName: state.location.name,
    elevation: Number.isFinite(Number(elevationHint)) ? Number(elevationHint) : state.location.elevation
  });
  syncNativeLocation(lat, lon, state.location.name);
  state.customElevation = null;
  const elevInput = document.getElementById('custom-elevation-input');
  if (elevInput) elevInput.value = '';

  document.querySelectorAll('.city-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.name === state.location.name);
  });

  if (radarMap) {
    safeRun('radarSetCenter', () => radarMap.setCenter(lat, lon, state.location.name));
  }

  const bundle = await weatherFusionService.fetchFusedWeather(lat, lon, {
    elevationHint,
    mode: state.experienceMode,
    onRevalidated: (freshBundle) => {
      if (!freshBundle || state.location.latitude !== lat || state.location.longitude !== lon) return;
      state.bundle = freshBundle;
      state.analysis = runAIForecastAnalysis(freshBundle, state.location.name, state.customElevation);
      renderAllSections();
      safeRun('syncAndroidHomeWidget', syncAndroidHomeWidget);
    }
  });
  state.bundle = bundle;
  setAppState({
    lat,
    lon,
    cityName: state.location.name,
    elevation: Math.round(Number(bundle.elevation) || 0)
  });
  state.analysis = runAIForecastAnalysis(bundle, state.location.name, null);
  state.timelineOffset = 0;
  state.dirtyAnalog = true;
  state.dirtyMatrix = true;
  state.metarObs = null;
  safeRun('clearMetarStrip', () => ui.setMetarObservation(null));
  const slider = document.getElementById('timeline-slider');
  if (slider) slider.value = '0';

  if (elevInput) elevInput.placeholder = `Rakım (${Math.round(Number(bundle.elevation) || 0)}m)`;

  renderAllSections();
  safeRun('confirmBootSuccess', tryConfirmBootSuccess);
  safeRun('syncAndroidHomeWidget', syncAndroidHomeWidget);

  // If user configured a Gemini API key, asynchronously refine the Hero summary via Gemini 2.5 Flash
  if (getSavedGeminiApiKey() && state.analysis && state.bundle) {
    generateGeminiActionSummary(state.analysis, state.bundle, state.timelineOffset)
      .then((refined) => {
        if (state.location.latitude === lat && state.location.longitude === lon && refined) {
          safeRun('geminiLiveUpdate', () => ui.renderGeminiHeroSummary(refined));
        }
      })
      .catch(() => {});
  }

  // Isolated non-blocking METAR ground truth + topographic filter
  fetchNearestMetar(lat, lon, bundle.elevation)
    .then((metar) => {
      if (!metar || state.location.latitude !== lat || state.location.longitude !== lon) return;
      safeRun('metarUpdate', () => {
        state.metarObs = metar;
        ui.setMetarObservation(metar);
        ui.renderMetarStrip(metar, state.analysis?.curSnap?.temperature_2m, state.analysis?.ensemble?.targetElevation);
      });
    })
    .catch((err) => console.warn('[Atmos Isolation] METAR skipped:', err?.message));

  if (state.prevLocationSnap) {
    safeRun('synopticLocationDelta', () => updateSynopticDeltaDisplay(state.analysis.nowIdx, true));
  }
  if (state.activeTab === 'route') {
    refreshOperationsMatrix().catch((e) => console.warn('[Atmos Isolation] matrix:', e?.message));
  }
  if (state.activeTab === 'atmosphere' && state.experienceMode === 'expert') {
    loadAnalogForCurrentLocation().catch((e) => console.warn('[Atmos Isolation] analog:', e?.message));
  }
  return bundle;
}

async function runRouteAnalysis(originObj, destObj, opts = {}) {
  state.dirtyRoute = false;
  state.routeOrigin = originObj;
  state.routeDest = destObj;
  if (opts.routeIndex !== undefined) state.routeIndex = opts.routeIndex;

  const box = document.getElementById('route-summary-box');
  if (box && !state.routeReport) {
    box.innerHTML = `<p class="card-sub-meta">OSRM karayolu rotası, rakım ve 4D ETA meteorolojisi hesaplanıyor...</p>`;
  }

  const { report, corridorContext } = await analyzeRouteMeteorology(originObj, destObj, {
    routeIndex: state.routeIndex,
    departureMs: state.routeDepartureMs,
    vehicleKey: state.routeVehicle,
    cachedContext: state.routeContext
  });
  state.routeContext = corridorContext;
  state.routeReport = report;

  ui.renderRouteProfile(report, {
    onSelectAlternative: (altIdx) => runRouteAnalysis(state.routeOrigin, state.routeDest, { routeIndex: altIdx }),
    onApplyRecommendedDeparture: (depMs) => {
      state.routeDepartureMs = depMs;
      const dtInp = document.getElementById('route-departure-input');
      if (dtInp) dtInp.value = formatLocalDateTimeInput(depMs);
      runRouteAnalysis(state.routeOrigin, state.routeDest);
    }
  });
  if (radarMap) {
    radarMap.setRouteData(originObj, destObj, report.waypoints, report.displayPath);
  }
}

function setupUIEvents() {
  // Standard vs Expert Experience Mode Toggle (Default: Standart)
  document.querySelectorAll('.mode-switch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode === 'expert' ? 'expert' : 'standard';
      state.experienceMode = mode;
      setAppState({ experienceMode: mode });
      document.querySelectorAll('.mode-switch-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.mode === mode);
      });
      ui.setExperienceMode(mode);
      if (state.analysis && state.bundle) {
        ui.renderHeaderMetrics(state.analysis, state.bundle, state.timelineOffset);
        ui.renderSnowAndBriefing(state.analysis);
        ui.renderSectorTelemetry(state.analysis);
        if (state.metarObs) {
          ui.renderMetarStrip(state.metarObs, state.analysis.curSnap?.temperature_2m, state.analysis.ensemble?.targetElevation);
        }
        renderActiveTabCanvases();
      }
      if (mode === 'expert') {
        ensureExpertBundleLoaded();
      }
    });
  });

  // iOS Segmented Control Tabs + Overview Mini-Radar shortcut + 7/10-Day toggle + Bento Spotlight Tilt
  document.querySelectorAll('.seg-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('overview-open-radar-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    switchTab('radar');
  });
  document.getElementById('overview-radar-card')?.addEventListener('click', () => {
    switchTab('radar');
  });

  document.querySelectorAll('.daily-span-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.daily-span-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.setDailySpanDays(Number(btn.dataset.days));
      if (state.analysis) {
        ui.renderHourlyAndDailyStrips(
          state.analysis,
          state.timelineOffset,
          (off) => jumpToTimelineOffset(off),
          (hoverOff) => previewAtmosphereAtOffset(hoverOff)
        );
      }
    });
  });

  // GPU-accelerated hover spotlight & subtle 3D tilt on desktop Bento cards
  if (typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches) {
    let tiltRaf = null;
    document.addEventListener('pointermove', (e) => {
      if (document.body.classList.contains('reduced-motion')) return;
      const card = e.target?.closest?.('.bento-card, .plugin-card');
      if (!card) return;
      if (tiltRaf) cancelAnimationFrame(tiltRaf);
      tiltRaf = requestAnimationFrame(() => {
        const rect = card.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 40) return;
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        card.style.setProperty('--spot-x', `${x.toFixed(1)}%`);
        card.style.setProperty('--spot-y', `${y.toFixed(1)}%`);
        const rx = ((y - 50) / 50) * -1.4;
        const ry = ((x - 50) / 50) * 1.4;
        card.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      });
    }, { passive: true });
    document.addEventListener('pointerout', (e) => {
      const card = e.target?.closest?.('.bento-card, .plugin-card');
      if (card && !card.contains(e.relatedTarget)) {
        card.style.transform = '';
      }
    }, { passive: true });
  }

  // Saved Cities Drawer (Apple Weather list)
  const citiesDrawer = document.getElementById('cities-drawer');
  const openCitiesBtn = document.getElementById('saved-cities-btn');
  const closeCitiesBtn = document.getElementById('close-cities-btn');
  const saveCurCityBtn = document.getElementById('save-current-city-btn');

  if (openCitiesBtn && citiesDrawer) {
    openCitiesBtn.addEventListener('click', () => {
      citiesDrawer.classList.add('open');
      citiesDrawer.setAttribute('aria-hidden', 'false');
      pushModalHistory('cities-drawer');
      refreshSavedCitiesDrawer();
    });
  }
  if (closeCitiesBtn && citiesDrawer) {
    closeCitiesBtn.addEventListener('click', () => {
      citiesDrawer.classList.remove('open');
      citiesDrawer.setAttribute('aria-hidden', 'true');
    });
  }
  if (citiesDrawer) {
    citiesDrawer.addEventListener('click', (e) => {
      if (e.target === citiesDrawer) {
        citiesDrawer.classList.remove('open');
        citiesDrawer.setAttribute('aria-hidden', 'true');
      }
    });
  }
  if (saveCurCityBtn) {
    saveCurCityBtn.addEventListener('click', () => {
      const exists = state.savedCities.some((c) => c.name === state.location.name);
      if (!exists) {
        state.savedCities.unshift({
          name: state.location.name,
          latitude: state.location.latitude,
          longitude: state.location.longitude,
          elevation: state.analysis?.ensemble?.targetElevation ?? state.bundle?.elevation ?? 100
        });
        try {
          localStorage.setItem(SAVED_CITIES_KEY, JSON.stringify(state.savedCities.slice(0, 12)));
        } catch {
          // Ignore storage quota
        }
        refreshSavedCitiesDrawer();
      }
    });
  }

  // ⚙️ Araçlar & Ayarlar Popover + What-If Lab Trigger
  const toolsMenuBtn = document.getElementById('tools-menu-btn');
  const toolsPopover = document.getElementById('tools-popover');
  const batteryOptBtn = document.getElementById('battery-opt-btn');
  function updateBatteryOptBtn() {
    if (!batteryOptBtn) return;
    const ignoring = isIgnoringBatteryOptimizations();
    if (ignoring === true) {
      batteryOptBtn.textContent = '🔋 Pil Optimizasyonu: Muaf ✓';
    } else if (ignoring === false) {
      batteryOptBtn.textContent = '🔋 Arka Plan Pil İzni Al';
    } else {
      batteryOptBtn.textContent = '🔋 Pil Optimizasyonu (Web)';
    }
  }
  updateBatteryOptBtn();
  batteryOptBtn?.addEventListener('click', () => {
    requestBatteryOptimizationExemption();
    setTimeout(updateBatteryOptBtn, 1200);
    toolsPopover?.classList.remove('open');
  });

  if (toolsMenuBtn && toolsPopover) {
    toolsMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !toolsPopover.classList.contains('open');
      toolsPopover.classList.toggle('open');
      if (willOpen) {
        updateToolsVersionBadge();
        updateBatteryOptBtn();
        pushModalHistory('tools-popover');
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.tools-menu-wrap')) toolsPopover.classList.remove('open');
    });
  }

  // What-If Sensitivity Lab Drawer (opened from ⚙️ Tools menu) + Presets
  const wiToolsBtn = document.getElementById('tools-whatif-btn');
  const wiDrawer = document.getElementById('whatif-drawer');
  const wiDrawerClose = document.getElementById('whatif-drawer-close');
  if (wiToolsBtn && wiDrawer) {
    wiToolsBtn.addEventListener('click', () => {
      toolsPopover?.classList.remove('open');
      wiDrawer.classList.add('open');
      wiDrawer.setAttribute('aria-hidden', 'false');
      pushModalHistory('whatif-drawer');
    });
  }
  if (wiDrawerClose && wiDrawer) {
    wiDrawerClose.addEventListener('click', () => {
      wiDrawer.classList.remove('open');
      wiDrawer.setAttribute('aria-hidden', 'true');
    });
  }
  if (wiDrawer) {
    wiDrawer.addEventListener('click', (e) => {
      if (e.target === wiDrawer) {
        wiDrawer.classList.remove('open');
        wiDrawer.setAttribute('aria-hidden', 'true');
      }
    });
  }

  // System & Verification Diagnostics Modal
  const diagBtn = document.getElementById('tools-diag-btn');
  const diagModal = document.getElementById('diag-modal');
  const diagCloseBtn = document.getElementById('diag-modal-close');

  function renderSystemDiagnosticsModal() {
    const nativeInfo = getNativeApkVersionInfo();
    const apkEl = document.getElementById('diag-apk-code');
    const otaEl = document.getElementById('diag-ota-build');
    const baroEl = document.getElementById('diag-baro-sensor');
    const locEl = document.getElementById('diag-loc-sync');
    const maeEl = document.getElementById('diag-mae');

    if (apkEl) {
      apkEl.textContent = nativeInfo.versionCode > 0
        ? `${nativeInfo.versionName || `1.0.${nativeInfo.versionCode}`} (Code: ${nativeInfo.versionCode})`
        : 'Web Önizleme (Native Yok)';
    }
    if (otaEl) {
      otaEl.textContent = `v${getCurrentVersionString()} (Build #${getCurrentBuildNumber()})`;
    }
    if (baroEl) {
      baroEl.textContent = ui.hasPressureSensor && ui.sensorPressureHpa !== null
        ? `Aktif (${ui.sensorPressureHpa.toFixed(1)} hPa)`
        : 'Yok';
    }
    if (locEl) {
      const appSt = getAppState();
      const syncTs = appSt.updatedAt || state.bundle?.cacheTimestamp || Date.now();
      const tStr = new Date(syncTs).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
      locEl.textContent = `${appSt.cityName || state.location.name} • ${tStr}`;
    }
    if (maeEl) {
      const ver = state.analysis?.verification;
      const maeT = Number(ver?.ensemble?.maeTempC);
      const modelList = Array.isArray(ver?.models) ? ver.models : [];
      const pressList = modelList.map((m) => Number(m.rmsePressHpa)).filter((n) => Number.isFinite(n));
      const avgPress = pressList.length > 0
        ? pressList.reduce((a, b) => a + b, 0) / pressList.length
        : null;

      let metarTag = '';
      if (state.metarObs?.isMetar && !state.metarObs.incompatible && Number.isFinite(Number(state.metarObs.tempC))) {
        const rawT = Number(state.analysis?.curSnap?.temperature_2m);
        const rawMsl = Number(state.analysis?.curSnap?.pressure_msl);
        const rawSurf = Number(state.analysis?.curSnap?.surface_pressure);
        const modP = Number.isFinite(rawMsl) ? rawMsl : (Number.isFinite(rawSurf) ? rawSurf : null);
        const dTVal = Number.isFinite(rawT) ? rawT - Number(state.metarObs.tempC) : null;
        const dT = dTVal !== null ? `${dTVal >= 0 ? '+' : ''}${dTVal.toFixed(1)}°C` : '--°C';
        const rawAlt = Number(state.metarObs.altimHpa);
        const dP = modP !== null && Number.isFinite(rawAlt)
          ? `${(modP - rawAlt) >= 0 ? '+' : ''}${(modP - rawAlt).toFixed(1)} hPa`
          : '-- hPa';
        metarTag = ` • ${state.metarObs.stationId} (${dT} / ${dP})`;
      }

      if (Number.isFinite(maeT)) {
        const pStr = avgPress !== null ? `${avgPress.toFixed(2)} hPa` : '-- hPa';
        maeEl.textContent = `MAE: ${maeT.toFixed(2)}°C / ${pStr}${metarTag}`;
      } else {
        maeEl.textContent = `Hesaplanıyor...${metarTag}`;
      }
    }
  }

  if (diagBtn && diagModal) {
    diagBtn.addEventListener('click', () => {
      toolsPopover?.classList.remove('open');
      renderSystemDiagnosticsModal();
      diagModal.classList.add('open');
      diagModal.setAttribute('aria-hidden', 'false');
      pushModalHistory('diag-modal');
    });
  }
  if (diagCloseBtn && diagModal) {
    diagCloseBtn.addEventListener('click', () => {
      diagModal.classList.remove('open');
      diagModal.setAttribute('aria-hidden', 'true');
    });
  }
  if (diagModal) {
    diagModal.addEventListener('click', (e) => {
      if (e.target === diagModal) {
        diagModal.classList.remove('open');
        diagModal.setAttribute('aria-hidden', 'true');
      }
    });
  }
  document.querySelectorAll('.wi-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (whatIf) whatIf.applyPreset(btn.dataset.preset);
    });
  });

  // Simulation Active Top Banner One-Tap Reset + Android Back Button (popstate) handler
  const simBannerReset = document.getElementById('sim-banner-reset-btn');
  if (simBannerReset) {
    simBannerReset.addEventListener('click', () => {
      if (whatIf) whatIf.applyPreset('reset');
      state.whatIfModified = false;
      state.customElevation = null;
      if (state.bundle) {
        state.analysis = runAIForecastAnalysis(state.bundle, state.location.name, null);
        renderAllSections();
      }
      updateSimulationBanner();
    });
  }

  window.addEventListener('popstate', () => {
    closeTopOverlayFromBack();
  });

  // Live Elevation & Micro-Climate Slider (0m - 3500m)
  const liveElevSlider = document.getElementById('live-elev-slider');
  const resetElevBtn = document.getElementById('reset-elev-btn');
  if (liveElevSlider) {
    liveElevSlider.addEventListener('input', () => {
      if (!state.bundle) return;
      const val = clamp(Number(liveElevSlider.value), 0, 3500);
      state.customElevation = val;
      state.analysis = runAIForecastAnalysis(state.bundle, state.location.name, val);
      renderAllSections();
      updateSimulationBanner();
    });
  }
  if (resetElevBtn) {
    resetElevBtn.addEventListener('click', () => {
      if (!state.bundle) return;
      state.customElevation = null;
      state.analysis = runAIForecastAnalysis(state.bundle, state.location.name, null);
      renderAllSections();
      updateSimulationBanner();
    });
  }

  // GPS locate (Native Capacitor Geolocation or Browser Geolocation)
  const gpsBtn = document.getElementById('gps-locate-btn');
  if (gpsBtn) {
    gpsBtn.addEventListener('click', async () => {
      gpsBtn.textContent = '⏳';
      try {
        const coords = await getNativeOrWebPosition();
        gpsBtn.textContent = '📍';
        loadLocation(coords.latitude, coords.longitude, 'GPS Konumum');
      } catch {
        gpsBtn.textContent = '📍';
      }
    });
  }

  // Live OTA Update Checker, Auto-Updater & Version Badge Controls
  let pendingUpdate = null;
  let otaRunning = false;
  const otaBanner = document.getElementById('ota-update-banner');
  const otaText = document.getElementById('ota-banner-text');
  const otaInstallBtn = document.getElementById('ota-install-btn');
  const otaDismissBtn = document.getElementById('ota-dismiss-btn');
  const topbarOtaBtn = document.getElementById('topbar-ota-btn');

  function updateToolsVersionBadge(explicitRemoteBuild = null) {
    const otaLine = document.getElementById('ota-version-line');
    const nativeLine = document.getElementById('native-version-line');
    const hintEl = document.getElementById('apk-upgrade-hint');
    const otaVer = getCurrentVersionString();
    const otaBuild = getCurrentBuildNumber();
    const nativeInfo = getNativeApkVersionInfo();
    const remoteMeta = getLastRemoteOtaMeta();
    const remoteBuild = Number(explicitRemoteBuild || remoteMeta?.buildNumber || 0);

    if (topbarOtaBtn) {
      topbarOtaBtn.textContent = `🔄 Güncelleme Denetle (v${otaVer})`;
    }
    if (otaLine) {
      otaLine.textContent = `Arayüz (OTA): v${otaVer}`;
    }
    if (nativeLine) {
      nativeLine.textContent = nativeInfo.versionName
        ? `APK Çekirdeği: ${nativeInfo.versionName}`
        : 'APK Çekirdeği: Web Önizleme';
    }
    if (hintEl) {
      const needsNewApk =
        nativeInfo.versionCode > 0 &&
        ((remoteBuild > 0 && remoteBuild > nativeInfo.versionCode) || otaBuild > nativeInfo.versionCode);
      hintEl.classList.toggle('hidden', !needsNewApk);
    }
  }

  updateToolsVersionBadge();

  async function installUpdateNow(info) {
    if (!info || otaRunning) return;
    otaRunning = true;
    if (otaInstallBtn) {
      otaInstallBtn.disabled = true;
      otaInstallBtn.style.display = 'none';
    }
    if (otaBanner && otaText) {
      otaBanner.classList.remove('hidden');
      otaText.textContent = `⏬ Yeni Sürüm (v${info.version}) indiriliyor...`;
    }
    try {
      await applyOTAUpdate(info, (msg, pct) => {
        if (otaText) otaText.textContent = `⏬ ${msg} (%${pct})`;
      });
    } catch (err) {
      otaRunning = false;
      if (otaText) otaText.textContent = `Güncelleme hatası: ${err?.message || 'Bilinmiyor'}`;
      if (otaInstallBtn) {
        otaInstallBtn.disabled = false;
        otaInstallBtn.style.display = '';
      }
    }
  }

  async function triggerOTACheck(manual = false) {
    if (otaRunning) return;
    if (manual && topbarOtaBtn) {
      topbarOtaBtn.textContent = `🔄 Denetleniyor (v${getCurrentVersionString()})...`;
    }
    const info = await checkForOTAUpdate();
    updateToolsVersionBadge(info.nextBuild || info.latestBuild || 0);

    if (info.available) {
      pendingUpdate = info;
      // On Android Capacitor runtime, automatically download & extract to Directory.Data/ota-dist and reload
      if (isNativeAndroid()) {
        await installUpdateNow(info);
        return;
      }
      if (otaBanner && otaText) {
        otaText.textContent = `✨ Yeni Sürüm Mevcut (v${info.version} • #${info.nextBuild}) — Şimdi Güncelle`;
        if (otaInstallBtn) otaInstallBtn.style.display = '';
        otaBanner.classList.remove('hidden');
      }
      return;
    }

    if (manual && otaBanner && otaText) {
      pendingUpdate = null;
      otaText.textContent = `✓ Uygulama güncel (v${getCurrentVersionString()} • #${getCurrentBuildNumber()})`;
      if (otaInstallBtn) otaInstallBtn.style.display = 'none';
      otaBanner.classList.remove('hidden');
      setTimeout(() => {
        otaBanner.classList.add('hidden');
        if (otaInstallBtn) otaInstallBtn.style.display = '';
      }, 3200);
    }
  }

  window.__triggerOTACheck = triggerOTACheck;

  if (otaInstallBtn) {
    otaInstallBtn.addEventListener('click', () => installUpdateNow(pendingUpdate));
  }
  if (otaDismissBtn && otaBanner) {
    otaDismissBtn.addEventListener('click', () => otaBanner.classList.add('hidden'));
  }

  document.getElementById('topbar-ota-btn')?.addEventListener('click', () => {
    toolsPopover?.classList.remove('open');
    triggerOTACheck(true);
  });

  // Editorial Inline Bento Scroll & Sky Immersion Mode
  document.getElementById('forecast-sheet-toggle')?.addEventListener('click', () => {
    setForecastSheetOpen(true);
  });
  document.getElementById('ed-glance-open-sheet')?.addEventListener('click', () => setForecastSheetOpen(true));
  const skyImmBtn = document.getElementById('sky-immersion-btn');
  skyImmBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = !document.body.classList.contains('sky-immersion');
    document.body.classList.toggle('sky-immersion', next);
    skyImmBtn.classList.toggle('active', next);
    skyImmBtn.setAttribute('aria-pressed', String(next));
  });
  document.addEventListener('click', (e) => {
    if (document.body.classList.contains('sky-immersion') && !e.target.closest('.editorial-topbar')) {
      document.body.classList.remove('sky-immersion');
      skyImmBtn?.classList.remove('active');
      skyImmBtn?.setAttribute('aria-pressed', 'false');
    }
  });

  // Eco / Pause animations
  const ecoBtn = document.getElementById('eco-pause-btn');
  if (ecoBtn) {
    ecoBtn.addEventListener('click', () => {
      state.ecoPaused = !state.ecoPaused;
      ecoBtn.classList.toggle('active', state.ecoPaused);
      ecoBtn.textContent = state.ecoPaused ? '▶️ Canlıya Al' : '⏸️ Eco Mod';
      if (atmosphere) atmosphere.setPaused(state.ecoPaused);
      if (radarMap) radarMap.setPaused(state.ecoPaused);
      toolsPopover?.classList.remove('open');
    });
  }

  // 3D WebGL Quality Mode selector (Auto / Yüksek / Mobil Dengeli / Performans)
  const qBtn = document.getElementById('quality-mode-btn');
  function applyQualityModeUI(mode, effectivePreset = null) {
    const rmMode = getAppState().reducedMotion || 'auto';
    const resolved = effectivePreset || resolveQualityPreset(mode, rmMode);
    if (atmosphere && typeof atmosphere.setQualityPreset === 'function') {
      atmosphere.setQualityPreset(resolved, mode === 'auto' ? 'auto' : 'manual');
    }
    if (weatherGlobe && typeof weatherGlobe.setQualityPreset === 'function') {
      weatherGlobe.setQualityPreset(resolved);
    }
    if (qBtn) {
      const modeName = mode === 'auto' ? `Oto (${resolved.shortLabel})` : resolved.shortLabel;
      qBtn.textContent = `🎨 3D Kalite: ${modeName}`;
    }
  }
  applyQualityModeUI(getAppState().qualityMode || 'auto');
  qBtn?.addEventListener('click', () => {
    const order = ['auto', 'high', 'balanced', 'performance'];
    const cur = getAppState().qualityMode || 'auto';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    setAppState({ qualityMode: next });
    applyQualityModeUI(next);
    toolsPopover?.classList.remove('open');
  });

  // Radar View Switcher (Leaflet Map vs 3D Weather Globe)
  const globeBtn = document.getElementById('radar-view-globe-btn');
  const mapBtn = document.getElementById('radar-view-map-btn');
  function setRadarViewMode(nextMode) {
    radarViewMode = nextMode === 'globe' ? 'globe' : 'map';
    const wrapEl = document.querySelector('#sec-map .map-canvas-wrap');
    const globeHost = document.getElementById('three-globe-host');
    const leafletEl = document.getElementById('leaflet-map');
    const windyEl = document.getElementById('windy-map-canvas');
    globeBtn?.classList.toggle('active', radarViewMode === 'globe');
    mapBtn?.classList.toggle('active', radarViewMode === 'map');
    wrapEl?.classList.toggle('globe-mode', radarViewMode === 'globe');
    globeHost?.classList.toggle('hidden', radarViewMode !== 'globe');
    leafletEl?.classList.toggle('hidden', radarViewMode === 'globe');
    windyEl?.classList.toggle('hidden', radarViewMode === 'globe');
    if (weatherGlobe) weatherGlobe.setActive(state.activeTab === 'radar' && radarViewMode === 'globe');
    if (radarMap) {
      radarMap.setTabActive(state.activeTab === 'radar' && radarViewMode === 'map');
      if (radarViewMode === 'map') radarMap.resize();
    }
  }
  globeBtn?.addEventListener('click', () => setRadarViewMode('globe'));
  mapBtn?.addEventListener('click', () => setRadarViewMode('map'));

  // Reduced Motion (Azaltılmış Hareket) toggle
  const rmBtn = document.getElementById('reduced-motion-btn');
  function syncReducedMotionUI(rmMode) {
    if (atmosphere) atmosphere.setReducedMotion(rmMode);
    if (rmBtn) {
      const label = rmMode === 'on' ? 'Açık' : rmMode === 'off' ? 'Kapalı' : 'Oto';
      rmBtn.textContent = `🎞️ Azaltılmış Hareket: ${label}`;
      rmBtn.classList.toggle('active', rmMode === 'on');
    }
  }
  syncReducedMotionUI(getAppState().reducedMotion || 'auto');
  rmBtn?.addEventListener('click', () => {
    const cur = getAppState().reducedMotion || 'auto';
    const next = cur === 'auto' ? 'on' : cur === 'on' ? 'off' : 'auto';
    setAppState({ reducedMotion: next });
    syncReducedMotionUI(next);
    toolsPopover?.classList.remove('open');
  });

  // Optional Gemini API Key Modal
  const gKeyBtn = document.getElementById('gemini-key-btn');
  const gKeyModal = document.getElementById('gemini-key-modal');
  const gKeyClose = document.getElementById('gemini-key-close');
  const gKeyInput = document.getElementById('gemini-key-input');
  const gKeySave = document.getElementById('gemini-key-save');
  const gKeyClear = document.getElementById('gemini-key-clear');

  gKeyBtn?.addEventListener('click', () => {
    toolsPopover?.classList.remove('open');
    if (gKeyInput) gKeyInput.value = getSavedGeminiApiKey();
    if (gKeyModal) {
      gKeyModal.classList.add('open');
      gKeyModal.setAttribute('aria-hidden', 'false');
      pushModalHistory('gemini-key-modal');
    }
  });
  gKeyClose?.addEventListener('click', () => {
    gKeyModal?.classList.remove('open');
    gKeyModal?.setAttribute('aria-hidden', 'true');
  });
  gKeyModal?.addEventListener('click', (e) => {
    if (e.target === gKeyModal) {
      gKeyModal.classList.remove('open');
      gKeyModal.setAttribute('aria-hidden', 'true');
    }
  });
  gKeySave?.addEventListener('click', async () => {
    setSavedGeminiApiKey(gKeyInput?.value || '');
    gKeyModal?.classList.remove('open');
    gKeyModal?.setAttribute('aria-hidden', 'true');
    if (state.analysis && state.bundle) {
      const refined = await generateGeminiActionSummary(state.analysis, state.bundle, state.timelineOffset);
      ui.renderGeminiHeroSummary(refined);
    }
  });
  gKeyClear?.addEventListener('click', () => {
    setSavedGeminiApiKey('');
    if (gKeyInput) gKeyInput.value = '';
    if (state.analysis && state.bundle) {
      const local = synthesizeActionAdvice(buildGeminiStructuredPayload(state.analysis, state.bundle, state.timelineOffset));
      ui.renderGeminiHeroSummary(local);
    }
  });

  // Search autocomplete + Android visualViewport virtual-keyboard lock & dropdown sizing
  const searchInp = document.getElementById('location-search-input');
  const dropdown = document.getElementById('search-results-dropdown');
  let searchTimer = null;
  let baselineVpHeight = window.visualViewport?.height || window.innerHeight;
  let imeUnlockTimer = null;

  function syncSearchDropdownToViewport() {
    if (!searchInp || !dropdown) return;
    const vv = window.visualViewport;
    const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const inpRect = searchInp.getBoundingClientRect();
    const availBelow = Math.max(110, Math.floor(visibleBottom - inpRect.bottom - 16));
    dropdown.style.maxHeight = `${Math.min(320, availBelow)}px`;
    dropdown.style.overflowY = 'auto';

    const imeLikelyOpen =
      Boolean(vv && vv.height < baselineVpHeight - 100) ||
      document.activeElement === searchInp;
    if (imeLikelyOpen) {
      clearTimeout(imeUnlockTimer);
      atmosphere?.setViewportLock(true);
    } else {
      clearTimeout(imeUnlockTimer);
      imeUnlockTimer = setTimeout(() => {
        const curVvH = window.visualViewport?.height || window.innerHeight;
        if (document.activeElement !== searchInp && curVvH >= baselineVpHeight - 80) {
          baselineVpHeight = Math.max(baselineVpHeight, curVvH);
          atmosphere?.setViewportLock(false);
        }
      }, 180);
    }
  }

  searchInp.addEventListener('focus', () => {
    baselineVpHeight = Math.max(baselineVpHeight, window.visualViewport?.height || window.innerHeight);
    atmosphere?.setViewportLock(true);
    syncSearchDropdownToViewport();
  });

  searchInp.addEventListener('blur', () => {
    setTimeout(syncSearchDropdownToViewport, 120);
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncSearchDropdownToViewport);
    window.visualViewport.addEventListener('scroll', syncSearchDropdownToViewport);
  }

  searchInp.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInp.value.trim();
    if (q.length < 2) {
      dropdown.classList.remove('open');
      return;
    }
    searchTimer = setTimeout(async () => {
      const results = await searchLocations(q);
      dropdown.innerHTML = results
        .map(
          (r, i) => `
        <div class="search-item" data-idx="${i}">
          <span><strong>${r.name}</strong> <small style="color:#94a3b8">${r.admin1}</small></span>
          <small style="color:#38bdf8">${Math.round(r.elevation)} m</small>
        </div>`
        )
        .join('');
      syncSearchDropdownToViewport();
      dropdown.classList.add('open');

      dropdown.querySelectorAll('.search-item').forEach((el) => {
        el.addEventListener('click', () => {
          const r = results[Number(el.dataset.idx)];
          dropdown.classList.remove('open');
          searchInp.value = r.name;
          searchInp.blur();
          loadLocation(r.latitude, r.longitude, r.name, r.elevation);
        });
      });
    }, 260);
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-cluster')) dropdown.classList.remove('open');
  });

  // Unit toggle inside ⚙️ tools popover
  const unitBtn = document.getElementById('unit-toggle-btn');
  if (unitBtn) {
    unitBtn.textContent = ui.unitSystem === 'imperial'
      ? '🌡️ Birim Seçimi: °C / °F (°F)'
      : '🌡️ Birim Seçimi: °C / °F (°C)';
    unitBtn.addEventListener('click', () => {
      const next = ui.unitSystem === 'metric' ? 'imperial' : 'metric';
      ui.setUnitSystem(next);
      setAppState({ unitSystem: next === 'imperial' ? 'F' : 'C' });
      unitBtn.textContent = next === 'metric' ? '🌡️ Birim Seçimi: °C / °F (°C)' : '🌡️ Birim Seçimi: °C / °F (°F)';
      renderAllSections();
      syncAndroidHomeWidget();
      toolsPopover?.classList.remove('open');
    });
  }

  // Exports inside ⚙️ tools popover
  document.getElementById('export-json-btn')?.addEventListener('click', () => {
    toolsPopover?.classList.remove('open');
    if (state.analysis) ui.exportReport('json', state.analysis, state.routeReport, state.analog);
  });
  document.getElementById('export-csv-btn')?.addEventListener('click', () => {
    toolsPopover?.classList.remove('open');
    if (state.analysis) ui.exportReport('csv', state.analysis, state.routeReport, state.analog);
  });

  // Collapsible Map Layers Popover + Layer, Wind Altitudes, Sat IR, Isobars
  const layersToggleBtn = document.getElementById('map-layers-toggle-btn');
  const layerPopover = document.getElementById('map-layer-popover');
  if (layersToggleBtn && layerPopover) {
    layersToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      layerPopover.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.map-floating-layers')) {
        layerPopover.classList.add('hidden');
      }
    });
  }

  document.querySelectorAll('.map-layer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.map-layer-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      updateMapLegend(btn.dataset.layer);
      if (radarMap) {
        radarMap.setLayer(btn.dataset.layer);
      }
      if (layerPopover) layerPopover.classList.add('hidden');
    });
  });

  document.querySelectorAll('.wind-lvl-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.wind-lvl-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (radarMap) {
        radarMap.setWindLevel(btn.dataset.level);
        updateMapLegend(radarMap.activeLayer);
      }
    });
  });

  const satBtn = document.getElementById('map-sat-btn');
  if (satBtn) {
    satBtn.addEventListener('click', () => {
      const next = !radarMap.showSatOverlay;
      radarMap.setSatelliteOverlay(next);
      satBtn.classList.toggle('active', next);
    });
  }

  const rvSlider = document.getElementById('rv-frame-slider');
  if (rvSlider) {
    rvSlider.addEventListener('input', () => {
      if (radarMap) radarMap.setRainViewerFrame(Number(rvSlider.value));
    });
  }

  const isoBtn = document.getElementById('map-isobars-btn');
  if (isoBtn) {
    isoBtn.addEventListener('click', () => {
      const next = !radarMap.showIsobars;
      radarMap.setIsobars(next);
      isoBtn.classList.toggle('active', next);
      if (layerPopover) layerPopover.classList.add('hidden');
    });
  }

  // Sounding mode switcher (Skew-T Log-P / Profile)
  document.querySelectorAll('.sounding-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sounding-mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.setSoundingMode(btn.dataset.mode);
      if (state.analysis) ui.renderVerticalSounding(state.analysis);
    });
  });

  // War Room horizon switcher (48h / 14d)
  document.querySelectorAll('.warroom-horizon-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.warroom-horizon-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.setWarRoomHorizon(btn.dataset.h);
      if (state.analysis) ui.renderWarRoomChart(state.analysis);
    });
  });

  // Custom Sentinel Alert Rule creator
  const addRuleBtn = document.getElementById('sent-add-rule-btn');
  if (addRuleBtn) {
    addRuleBtn.addEventListener('click', () => {
      const t850 = Number(document.getElementById('sent-t850')?.value ?? -4);
      const rh = Number(document.getElementById('sent-rh')?.value ?? 80);
      const dp = Number(document.getElementById('sent-dp')?.value ?? -2);
      const id = `custom_${Date.now()}`;
      state.sentinelRules.unshift({
        id,
        title: 'Özel Kullanıcı Kuralı',
        formula: `850 hPa ≤ ${t850}°C + Nem ≥ %${rh} + 3s ΔP ≤ ${dp} hPa`,
        enabled: true,
        severity: 'danger',
        thresholds: { t850Max: t850, rhMin: rh, pressDropMax: dp }
      });
      renderSentinelPanel();
    });
  }

  const matrixRefreshBtn = document.getElementById('matrix-refresh-btn');
  if (matrixRefreshBtn) {
    matrixRefreshBtn.addEventListener('click', () => refreshOperationsMatrix());
  }

  const routeModeBtn = document.getElementById('map-route-mode-btn');
  if (routeModeBtn) {
    routeModeBtn.addEventListener('click', () => {
      const next = !radarMap.routeMode;
      radarMap.setRouteMode(next);
      routeModeBtn.classList.toggle('active', next);
      routeModeBtn.textContent = next ? '📍 2 Nokta Seçin...' : '📍 Rota Çiz';
    });
  }

  document.getElementById('map-zoom-in').addEventListener('click', () => radarMap.setZoom(radarMap.zoom + 1));
  document.getElementById('map-zoom-out').addEventListener('click', () => radarMap.setZoom(radarMap.zoom - 1));

  // Timeline slider + Play/Pause
  const slider = document.getElementById('timeline-slider');
  const playBtn = document.getElementById('timeline-play-btn');
  slider.addEventListener('input', () => {
    state.timelineOffset = Number(slider.value);
    syncVisualsAtOffset(state.timelineOffset);
  });

  playBtn.addEventListener('click', () => {
    state.timelinePlaying = !state.timelinePlaying;
    playBtn.textContent = state.timelinePlaying ? '⏸ Duraklat' : '▶ Oynat';
    if (state.timelinePlaying) {
      state.timelineTimer = setInterval(() => {
        state.timelineOffset = state.timelineOffset >= 48 ? -6 : state.timelineOffset + 1;
        slider.value = String(state.timelineOffset);
        syncVisualsAtOffset(state.timelineOffset);
      }, 650);
    } else {
      clearInterval(state.timelineTimer);
    }
  });

  // Sector Mode switcher
  document.querySelectorAll('.sector-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.sector-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      ui.setSectorMode(tab.dataset.sector);
      if (state.analysis) ui.renderSectorTelemetry(state.analysis);
    });
  });

  // Temp Horizon switcher (48h / 14d)
  document.querySelectorAll('.temp-horizon-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.temp-horizon-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.setTempHorizon(btn.dataset.h);
      if (state.analysis) ui.renderTempEnsembleChart(state.analysis);
    });
  });

  // Route form, departure clock & vehicle profile
  const depInput = document.getElementById('route-departure-input');
  const vehSelect = document.getElementById('route-vehicle-select');
  if (depInput) {
    depInput.value = formatLocalDateTimeInput(state.routeDepartureMs);
    depInput.addEventListener('change', () => {
      const parsed = Date.parse(depInput.value);
      if (Number.isFinite(parsed)) {
        state.routeDepartureMs = parsed;
        runRouteAnalysis(state.routeOrigin, state.routeDest);
      }
    });
  }
  if (vehSelect) {
    vehSelect.addEventListener('change', () => {
      state.routeVehicle = vehSelect.value || 'car';
      runRouteAnalysis(state.routeOrigin, state.routeDest);
    });
  }

  document.getElementById('route-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const origQ = document.getElementById('route-origin-input').value.trim();
    const destQ = document.getElementById('route-dest-input').value.trim();
    const [oRes, dRes] = await Promise.all([searchLocations(origQ), searchLocations(destQ)]);
    const o = oRes[0] || PRESET_LOCATIONS[0];
    const d = dRes[0] || PRESET_LOCATIONS[1];
    state.routeContext = null;
    state.routeIndex = 0;
    await runRouteAnalysis(
      { lat: o.latitude, lon: o.longitude, name: o.name },
      { lat: d.latitude, lon: d.longitude, name: d.name }
    );
  });

  let resizeDebounce = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeDebounce);
    resizeDebounce = setTimeout(() => {
      renderAllSections();
      renderActiveTabCanvases();
    }, 180);
  });
}

async function boot() {
  // Immediately hydrate & reflect last selected location BEFORE network requests
  let hydrated = getAppState();
  try {
    hydrated = await Promise.race([
      hydrateAppStateFromIdb(),
      new Promise((resolve) => setTimeout(() => resolve(getAppState()), 1500))
    ]);
  } catch (err) {
    console.warn('[Boot] State hydration fallback:', err?.message);
  }

  state.location = {
    latitude: hydrated.lat,
    longitude: hydrated.lon,
    name: hydrated.cityName,
    elevation: hydrated.elevation
  };
  state.experienceMode = hydrated.experienceMode;
  safeRun('initHeroTitle', () => {
    const titleEl = document.getElementById('hero-location-title');
    if (titleEl) titleEl.textContent = state.location.name;
    const coordsEl = document.getElementById('hero-coords');
    if (coordsEl) {
      coordsEl.textContent = `${Number(state.location.latitude).toFixed(3)}°K, ${Number(state.location.longitude).toFixed(3)}°D • Rakım: ${Math.round(Number(state.location.elevation) || 0)} m`;
    }
  });

  safeRun('initAtmosphere', () => {
    const initialPreset = resolveQualityPreset(hydrated.qualityMode || 'auto', hydrated.reducedMotion || 'auto');
    atmosphere = new ThreeAtmosphereScene(
      document.getElementById('atmosphere-canvas'),
      document.getElementById('atmosphere-webgl-canvas'),
      {
        qualityPreset: initialPreset,
        reducedMotion: hydrated.reducedMotion || 'auto',
        onQualityChange: (preset) => {
          const qb = document.getElementById('quality-mode-btn');
          const qm = getAppState().qualityMode || 'auto';
          if (qb) qb.textContent = `🎨 3D Kalite: ${qm === 'auto' ? `Oto (${preset.shortLabel})` : preset.shortLabel}`;
        },
        onDegraded: (reason) => {
          console.info('[ThreeAtmosphereScene] 2D graceful fallback active:', reason);
        }
      }
    );
    atmosphere.start();
  });

  safeRun('initWeatherGlobe', () => {
    const globePreset = resolveQualityPreset(hydrated.qualityMode || 'auto', hydrated.reducedMotion || 'auto');
    weatherGlobe = new ThreeWeatherGlobe(document.getElementById('three-globe-host'), {
      qualityPreset: globePreset,
      onSelectLocation: (lat, lon, cityName, elev) => loadLocation(lat, lon, cityName, elev)
    });
  });

  const hoverHud = document.getElementById('map-hover-hud');
  safeRun('initRadarMap', () => {
    radarMap = new WindyRadarMap(document.getElementById('windy-map-canvas'), {
      onSelectLocation: (lat, lon) => loadLocation(lat, lon),
      onInspectPoint: (spot) => {
        if (spot) pushModalHistory('map-point-card');
        ui.renderMapPointCard(spot, {
          onClose: () => {
            radarMap.inspectedPoint = null;
          },
          onMakeStation: (pt) => {
            ui.renderMapPointCard(null);
            loadLocation(pt.lat, pt.lon, null, pt.elevationM);
          }
        });
      },
      onRainViewerReady: (meta, frameIdx) => {
        ui.renderRainViewerBar(meta, frameIdx, radarMap?.activeLayer || 'radar', state.timelineOffset);
      },
      onGridStatus: (grid) => {
        const srcEl = document.getElementById('data-source-pill');
        if (srcEl && (grid?.sourceMode === 'rate-limited-cache' || grid?.sourceMode === 'stale-cache')) {
          const tsStr = grid.cacheTimestamp
            ? new Date(grid.cacheTimestamp).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
            : '';
          srcEl.textContent = tsStr ? `Radar 429 — Önbellek (${tsStr})` : 'Radar — Önbellek Verisi';
          srcEl.className = 'status-pill pill-fallback';
        }
      },
      onRoutePointsReady: (start, end) => {
        const btn = document.getElementById('map-route-mode-btn');
        radarMap.setRouteMode(false);
        if (btn) {
          btn.classList.remove('active');
          btn.textContent = '📍 Rota Çiz';
        }
        state.routeContext = null;
        state.routeIndex = 0;
        runRouteAnalysis(start, end);
        switchTab('route');
      },
      onHoverTelemetry: (info) => {
        if (!hoverHud) return;
        if (!info) {
          hoverHud.style.display = 'none';
          return;
        }
        hoverHud.style.display = 'block';
        hoverHud.innerHTML =
          `<b>${info.lat.toFixed(2)}°K, ${info.lon.toFixed(2)}°D</b> • ${ui.fmtTemp(info.tempC)} • 💨 ${ui.fmtSpeed(info.speedKmh)} (${info.dirDeg}°) • 💧 ${ui.fmtPrecip(info.precipMm)} • ${Math.round(info.pressureHpa)} hPa`;
      }
    });
    updateMapLegend(radarMap.activeLayer);
    if (state.activeTab === 'radar') {
      radarMap.setTabActive(true);
    }
  });

  safeRun('initWhatIf', () => {
    whatIf = new WhatIfSimulator(document.getElementById('whatif-container'), {
      formatTemp: (c) => ui.fmtTemp(c),
      formatSpeed: (k) => ui.fmtSpeed(k),
      formatDepth: (cm) => ui.fmtDepth(cm),
      onStateChange: (modified) => {
        state.whatIfModified = Boolean(modified);
        updateSimulationBanner();
      }
    });
  });

  ui.setUnitSystem(hydrated.unitSystem === 'F' ? 'imperial' : 'metric');
  document.querySelectorAll('.mode-switch-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === state.experienceMode);
  });

  ui.setExperienceMode(state.experienceMode);
  safeRun('setupUIEvents', setupUIEvents);
  safeRun('registerBackButton', () => registerAndroidBackButton(closeTopOverlayFromBack));

  safeRun('initBarometer', () => {
    initBarometerSensor((sensorPayload) => {
      ui.setSensorPressure(sensorPayload);
      if (state.analysis && state.bundle) {
        safeRun('sensorHeaderUpdate', () => ui.renderHeaderMetrics(state.analysis, state.bundle, state.timelineOffset));
      }
    });
  });

  // Smart single-layer splash: close <=500ms if cached, max 1800ms on cold network launch
  const splashFailsafe = setTimeout(() => hideLaunchSplashWhenReady(false), 1800);
  try {
    const initialBundle = await loadLocation(
      state.location.latitude,
      state.location.longitude,
      state.location.name,
      state.location.elevation
    );
    clearTimeout(splashFailsafe);
    hideLaunchSplashWhenReady(Boolean(initialBundle?.fromCache));
    safeRun('confirmBootSuccess', tryConfirmBootSuccess);
  } catch (err) {
    console.warn('[Boot] Primary loadLocation recovered with fallback:', err?.message);
    clearTimeout(splashFailsafe);
    hideLaunchSplashWhenReady(false);
  }

  // Non-blocking background OTA release check shortly after boot
  setTimeout(() => {
    if (typeof window.__triggerOTACheck === 'function') {
      window.__triggerOTACheck(false);
    }
  }, 3200);
}

boot();

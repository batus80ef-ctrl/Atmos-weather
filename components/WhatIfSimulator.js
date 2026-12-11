/**
 * @file components/WhatIfSimulator.js
 * Interactive "What-If" Atmospheric & Snow/Frost Laboratory.
 * Adjusts temperature, humidity, pressure, wind, elevation, snow albedo depth,
 * precipitation rate, and night cloud cover in real time to observe phase shifts,
 * SLR, rain/snow altitude boundary, and snow-albedo radiative night frost.
 */

import { clamp } from '../services/weatherService.js';
import {
  computeWetBulb,
  computeDewPoint,
  computeLCLHeight,
  analyzeBlackIce
} from '../engine/atmosphericPhysics.js';
import {
  classifyPrecipitationPhase,
  computeDynamicSLR,
  computeSnowAlbedoCooling
} from '../engine/precipitationSnowPhysics.js';

export class WhatIfSimulator {
  constructor(container, { formatTemp, formatSpeed, formatDepth, onStateChange } = {}) {
    this.container = container;
    this.formatTemp = formatTemp || ((c) => `${c.toFixed(1)}°C`);
    this.formatSpeed = formatSpeed || ((k) => `${Math.round(k)} km/sa`);
    this.formatDepth = formatDepth || ((cm) => `${cm.toFixed(1)} cm`);
    this.onStateChange = onStateChange;

    this.state = {
      tempC: 0.5,
      rhPct: 86,
      pressureHpa: 1004,
      windKmh: 22,
      elevationM: 850,
      snowDepthCm: 6,
      precipMmHr: 2.5,
      nightCloudPct: 20
    };

    this.baseline = { ...this.state };
    this._renderShell();
    this._recalculate();
  }

  syncFromAnalysis(analysis) {
    const snap = analysis.curSnap;
    const sim = analysis.curSim;
    this.baseline = {
      tempC: clamp(Number(snap.temperature_2m.toFixed(1)), -20, 30),
      rhPct: Math.round(clamp(snap.relative_humidity_2m, 15, 100)),
      pressureHpa: Math.round(clamp(snap.surface_pressure, 800, 1045)),
      windKmh: Math.round(clamp(snap.wind_speed_10m, 0, 95)),
      elevationM: Math.round(clamp(analysis.ensemble.targetElevation, 0, 3500)),
      snowDepthCm: Number(clamp(sim.netSnowDepthCm || 0, 0, 60).toFixed(1)),
      precipMmHr: Number(clamp(snap.precipitation || 1.2, 0, 15).toFixed(1)),
      nightCloudPct: Math.round(clamp(snap.cloud_cover, 0, 100))
    };
    this.state = { ...this.baseline };
    this._syncInputs();
    this._recalculate();
  }

  applyPreset(preset) {
    if (preset === 'cold') {
      this.state.tempC = Number(clamp(this.state.tempC - 3, -20, 25).toFixed(1));
    } else if (preset === 'humid') {
      this.state.rhPct = Math.round(clamp(this.state.rhPct + 15, 15, 100));
    } else if (preset === 'windy') {
      this.state.windKmh = Math.round(clamp(this.state.windKmh + 20, 0, 90));
    } else if (preset === 'reset') {
      this.state = { ...this.baseline };
    }
    this._syncInputs();
    this._recalculate();
  }

  _renderShell() {
    const sliders = [
      { id: 'tempC', label: '2m Hava Sıcaklığı (°C)', min: -20, max: 25, step: 0.5, unit: '°C' },
      { id: 'rhPct', label: 'Bağıl Nem (%)', min: 15, max: 100, step: 1, unit: '%' },
      { id: 'pressureHpa', label: 'Yüzey Basıncı (hPa)', min: 920, max: 1040, step: 1, unit: 'hPa' },
      { id: 'windKmh', label: 'Rüzgar Hızı (km/sa)', min: 0, max: 90, step: 1, unit: 'km/sa' },
      { id: 'elevationM', label: 'İstasyon Rakımı (m)', min: 0, max: 3200, step: 50, unit: 'm' },
      { id: 'snowDepthCm', label: 'Zemin Kar Örtüsü / Albedo (cm)', min: 0, max: 50, step: 0.5, unit: 'cm' },
      { id: 'precipMmHr', label: 'Saatlik Yağış Şiddeti (mm/sa)', min: 0, max: 15, step: 0.2, unit: 'mm/sa' },
      { id: 'nightCloudPct', label: 'Gece Bulutluluğu (%)', min: 0, max: 100, step: 5, unit: '%' }
    ];

    this.container.innerHTML = `
      <div class="whatif-grid">
        <div class="whatif-controls">
          <div class="whatif-head">
            <span>Parametre Sürgüleri</span>
            <button type="button" class="btn-ghost btn-sm" id="whatif-reset-btn">Canlı Veriye Sıfırla</button>
          </div>
          <div class="slider-list">
            ${sliders
              .map(
                (s) => `
              <label class="slider-item">
                <div class="slider-meta">
                  <span>${s.label}</span>
                  <strong id="wi-val-${s.id}">${this.state[s.id]} ${s.unit}</strong>
                </div>
                <input type="range" id="wi-in-${s.id}" min="${s.min}" max="${s.max}" step="${s.step}" value="${this.state[s.id]}" />
              </label>`
              )
              .join('')}
          </div>
        </div>
        <div class="whatif-results" id="whatif-results"></div>
      </div>
    `;

    sliders.forEach((s) => {
      const inp = this.container.querySelector(`#wi-in-${s.id}`);
      inp.addEventListener('input', () => {
        this.state[s.id] = Number(inp.value);
        this.container.querySelector(`#wi-val-${s.id}`).textContent = `${this.state[s.id]} ${s.unit}`;
        this._recalculate();
      });
    });

    this.container.querySelector('#whatif-reset-btn').addEventListener('click', () => {
      this.state = { ...this.baseline };
      this._syncInputs();
      this._recalculate();
    });
  }

  _syncInputs() {
    const units = {
      tempC: '°C',
      rhPct: '%',
      pressureHpa: 'hPa',
      windKmh: 'km/sa',
      elevationM: 'm',
      snowDepthCm: 'cm',
      precipMmHr: 'mm/sa',
      nightCloudPct: '%'
    };
    Object.keys(this.state).forEach((k) => {
      const inp = this.container.querySelector(`#wi-in-${k}`);
      const lbl = this.container.querySelector(`#wi-val-${k}`);
      if (inp) inp.value = this.state[k];
      if (lbl) lbl.textContent = `${this.state[k]} ${units[k]}`;
    });
  }

  isModified() {
    return Object.keys(this.state).some(
      (k) => Math.abs(Number(this.state[k]) - Number(this.baseline[k])) > 0.05
    );
  }

  _recalculate() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.isModified(), this.state);
    }
    const s = this.state;
    const tw = computeWetBulb(s.tempC, s.rhPct);
    const td = computeDewPoint(s.tempC, s.rhPct);
    const lcl = computeLCLHeight(s.tempC, td);
    const t850 = s.tempC - (1450 - s.elevationM) * 0.0065;
    const fzLevel = s.elevationM + Math.max(0, s.tempC) * 154;
    const snowLineM = Math.round(clamp(fzLevel - 240, 0, 4800));

    const hourMock = {
      temperature_2m: s.tempC,
      relative_humidity_2m: s.rhPct,
      precipitation: s.precipMmHr,
      wind_speed_10m: s.windKmh,
      cloud_cover: s.nightCloudPct,
      shortwave_radiation: 0,
      temperature_850hPa: t850,
      temperature_700hPa: t850 - 9,
      freezing_level_height: fzLevel
    };

    const phaseInfo = classifyPrecipitationPhase(hourMock, s.elevationM);
    const slr = computeDynamicSLR(s.tempC, tw, t850, s.windKmh);
    const snow6hCm = Number((s.precipMmHr * 6 * phaseInfo.snowFraction * (slr / 10)).toFixed(1));
    const frost = computeSnowAlbedoCooling(hourMock, s.snowDepthCm);
    const blackIce = analyzeBlackIce({ ...hourMock, temperature_2m: frost.adjustedTempC }, s.precipMmHr, s.snowDepthCm);

    const out = this.container.querySelector('#whatif-results');
    out.innerHTML = `
      <div class="wi-kpi-grid">
        <div class="wi-kpi">
          <span class="wi-k-label">Yağış Fazı</span>
          <strong class="wi-k-val accent-cyan">${phaseInfo.phase}</strong>
          <small>Yaş Hazne (Tw): ${this.formatTemp(tw)}</small>
        </div>
        <div class="wi-kpi">
          <span class="wi-k-label">Dinamik SLR & 6s Kar</span>
          <strong class="wi-k-val accent-sky">${slr}:1 → ${this.formatDepth(snow6hCm)}</strong>
          <small>Rüzgar sıkışması dahil</small>
        </div>
        <div class="wi-kpi">
          <span class="wi-k-label">Kar / Yağmur Sınırı</span>
          <strong class="wi-k-val">${snowLineM} m</strong>
          <small>0°C İzotermi: ${Math.round(fzLevel)} m</small>
        </div>
        <div class="wi-kpi">
          <span class="wi-k-label">Kar-Albedo Gece Ayazı</span>
          <strong class="wi-k-val ${frost.coolingDeltaC <= -2 ? 'accent-rose' : 'accent-amber'}">${this.formatTemp(frost.adjustedTempC)} (${frost.coolingDeltaC}°C)</strong>
          <small>${frost.active ? 'Radyatif soğuma aktif' : 'Albedo ayaz eşiği altı'}</small>
        </div>
        <div class="wi-kpi">
          <span class="wi-k-label">Gizli Buzlanma & Yol</span>
          <strong class="wi-k-val ${blackIce.riskScore >= 50 ? 'accent-rose' : 'accent-emerald'}">%${blackIce.riskScore} (${blackIce.level})</strong>
          <small>Asfalt yüzeyi: ${this.formatTemp(blackIce.roadSurfaceTemp)}</small>
        </div>
        <div class="wi-kpi">
          <span class="wi-k-label">Bulut Tabanı (LCL) & Çiy</span>
          <strong class="wi-k-val">${lcl} m</strong>
          <small>Çiy Noktası (Td): ${this.formatTemp(td)}</small>
        </div>
      </div>
      <div class="wi-summary-note">
        ${frost.frostWarning ? `<div class="badge-alert danger">${frost.frostWarning}</div>` : ''}
        <p><strong>Fizik Yorumu:</strong> ${s.elevationM} m rakımda ${s.pressureHpa} hPa basınç ve %${s.rhPct} nem altında yaş hazne sıcaklığı <strong>${tw}°C</strong> hesaplandı. ${
          s.windKmh > 25 ? `Yüksek rüzgar (${s.windKmh} km/sa) kar kristallerini kırarak SLR'yi ${slr}:1 oranına sıkıştırıyor.` : `Sakin rüzgar kristal yapısını koruyarak SLR'yi ${slr}:1 seviyesinde tutuyor.`
        }</p>
      </div>
    `;
  }
}

/**
 * @file plugins/AirQualityPlugin.js
 * Modular Plugin: Air Quality, Particulate Matter (PM2.5/PM10/O3/NO2) & Health Advice.
 */

import { clamp, safeNum } from '../services/weatherService.js';

export const AirQualityPlugin = {
  id: 'air-quality',
  title: 'Hava Kalitesi & Solunum',
  icon: '🫁',
  version: '2.0.0',
  order: 10,
  description: 'EAQI, PM2.5, PM10, Ozon ve solunum/havalandırma önerisi.',

  compute({ analysis, bundle, offset = 0 }) {
    const idx = clamp(analysis.nowIdx + offset, 0, Math.max(0, (analysis.ensemble?.times?.length || 1) - 1));
    const aq = bundle?.airQuality || {};
    const eaqi = Math.round(safeNum(aq.european_aqi?.[idx], 24));
    const pm25 = Number(safeNum(aq.pm2_5?.[idx], 10).toFixed(1));
    const pm10 = Number(safeNum(aq.pm10?.[idx], 18).toFixed(1));
    const o3 = Math.round(safeNum(aq.ozone?.[idx], 55));
    const no2 = Number(safeNum(aq.nitrogen_dioxide?.[idx], 14).toFixed(1));

    let status = 'Temiz Hava';
    let tone = 'good';
    let advice = 'Pencere havalandırması ve açık hava sporu için çok uygun.';

    if (eaqi > 75) {
      status = 'Hassas / Kirli';
      tone = 'danger';
      advice = 'Yoğun dış mekan egzersizini sınırlayın; hassas gruplar maske takmalı.';
    } else if (eaqi > 50) {
      status = 'Orta-Hassas';
      tone = 'warn';
      advice = 'Astım/alerji hassasiyeti olanlar uzun koşulardan kaçınmalı.';
    } else if (eaqi > 25) {
      status = 'Kabul Edilebilir';
      tone = 'neutral';
      advice = 'Genel nüfus için güvenli; ana arterlerde trafik saatine dikkat edin.';
    }

    return {
      eaqi,
      pm25,
      pm10,
      o3,
      no2,
      status,
      tone,
      badge: `EAQI ${eaqi} • ${status}`,
      advice,
      spectrumPct: clamp((eaqi / 110) * 100, 4, 96)
    };
  },

  render(d) {
    return `
      <div class="plugin-kpi-row">
        <div><span>PM2.5</span><strong>${d.pm25} µg/m³</strong></div>
        <div><span>PM10</span><strong>${d.pm10} µg/m³</strong></div>
        <div><span>O₃ / NO₂</span><strong>${d.o3} / ${d.no2}</strong></div>
      </div>
      <div class="aqi-spectrum-bar" style="margin:8px 0"><span class="aqi-dot" style="left:${d.spectrumPct.toFixed(1)}%"></span></div>
      <p class="plugin-note">${d.advice}</p>
    `;
  }
};

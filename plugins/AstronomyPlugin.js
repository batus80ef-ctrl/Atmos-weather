/**
 * @file plugins/AstronomyPlugin.js
 * Modular Plugin: Sunrise/Sunset, Golden & Blue Hours, Moon Phase & Sky Clarity.
 */

import { clamp, safeNum } from '../services/weatherService.js';
import { computeCelestialState } from '../engine/atmosphericPhysics.js';

export const AstronomyPlugin = {
  id: 'astronomy',
  title: 'Astronomi & Işık Penceresi',
  icon: '🌙',
  version: '2.0.0',
  order: 20,
  description: 'Gün doğumu/batımı, Altın/Mavi saat, Ay evresi ve gökyüzü gözlem netliği.',

  compute({ analysis, bundle, offset = 0 }) {
    const idx = clamp(analysis.nowIdx + offset, 0, Math.max(0, (analysis.ensemble?.times?.length || 1) - 1));
    const iso = analysis.ensemble?.times?.[idx];
    const cel = computeCelestialState(iso, bundle.latitude, bundle.longitude);
    const cloudLow = safeNum(analysis.ensemble?.cloud_cover_low?.[idx], 30);
    const cloudHigh = safeNum(analysis.ensemble?.cloud_cover_high?.[idx], 30);
    const clarityPct = Math.round(clamp(100 - (cloudLow * 0.85 + cloudHigh * 0.35), 5, 100));

    let tone = 'neutral';
    if (clarityPct >= 75) tone = 'good';
    else if (clarityPct < 35) tone = 'warn';

    return {
      cel,
      clarityPct,
      tone,
      badge: `${cel.moonPhaseName} • %${cel.moonIllumPct}`
    };
  },

  render(d) {
    const c = d.cel;
    const altNorm = Math.max(0, Math.min(1, (c.sunAltDeg + 6) / 60));
    const dotX = (18 + altNorm * 144).toFixed(1);
    const dotY = (44 - Math.sin(altNorm * Math.PI) * 32).toFixed(1);
    return `
      <svg viewBox="0 0 180 54" width="100%" height="50" style="display:block;margin-bottom:6px">
        <path d="M 18 44 A 72 34 0 0 1 162 44" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="2" stroke-dasharray="3 3"/>
        <line x1="10" y1="44" x2="170" y2="44" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
        <circle cx="${dotX}" cy="${dotY}" r="5.5" fill="${c.sunAltDeg >= 0 ? '#fbbf24' : '#94a3b8'}" />
        <text x="16" y="52" fill="rgba(255,255,255,0.55)" font-size="8.5">${c.sunrise}</text>
        <text x="142" y="52" fill="rgba(255,255,255,0.55)" font-size="8.5">${c.sunset}</text>
      </svg>
      <div class="plugin-kpi-row">
        <div><span>Gün Doğumu</span><strong>${c.sunrise}</strong></div>
        <div><span>Gün Batımı</span><strong>${c.sunset}</strong></div>
        <div><span>Netlik</span><strong>%${d.clarityPct}</strong></div>
      </div>
      <div class="plugin-detail-list">
        <div><span>Altın Saat:</span> <b>${c.goldenMorning}</b> • <b>${c.goldenEvening}</b></div>
        <div><span>Aktif Evre:</span> <b>${c.lightWindow}</b> (${c.sunAltDeg}°)</div>
      </div>
    `;
  }
};

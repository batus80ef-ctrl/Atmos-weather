/**
 * @file plugins/SmartCommutePlugin.js
 * Modular Plugin: Outdoor Walk, Commute & Travel Comfort Score (0-100)
 * computed from precipitation probability, wind gusts, black ice, visibility, and apparent temp.
 */

import { clamp, safeNum } from '../services/weatherService.js';

export const SmartCommutePlugin = {
  id: 'smart-commute',
  title: 'Dışarı Çıkma & Ulaşım Skoru',
  icon: '🚶',
  version: '2.0.0',
  order: 30,
  description: 'Yağış, rüzgar hamlesi, buzlanma ve görüşe göre dış mekan & ulaşım konfor skoru.',

  compute({ analysis, offset = 0, ui }) {
    const ens = analysis.ensemble;
    const idx = clamp(analysis.nowIdx + offset, 0, Math.max(0, (ens?.times?.length || 1) - 1));
    const sim = analysis.simRows?.[idx] || analysis.curSim || {};

    const pop = safeNum(ens.precipProbPct?.[idx], 0);
    const precip = safeNum(ens.precipitation?.[idx], 0);
    const gust = safeNum(ens.wind_gusts_10m?.[idx], 15);
    const visKm = safeNum(ens.visibility?.[idx], 16000) / 1000;
    const appTemp = safeNum(ens.apparent_temperature?.[idx], 10);
    const blackIce = safeNum(sim.blackIce?.riskScore, 0);

    let penalty = 0;
    penalty += clamp(pop * 0.35 + precip * 9, 0, 38);
    penalty += gust >= 28 ? clamp((gust - 25) * 0.85, 0, 28) : 0;
    penalty += clamp(blackIce * 0.32, 0, 26);
    penalty += visKm < 4 ? clamp((4 - visKm) * 6, 0, 20) : 0;
    if (appTemp < 0) penalty += clamp(Math.abs(appTemp) * 1.4, 0, 16);
    else if (appTemp > 31) penalty += clamp((appTemp - 31) * 2.2, 0, 16);

    const score = Math.round(clamp(100 - penalty, 10, 100));

    // Scan next 12h for best 2h outdoor window
    let bestOff = 0;
    let bestPen = Infinity;
    for (let k = 0; k < 12; k++) {
      const ki = analysis.nowIdx + k;
      if (ki >= ens.times.length) break;
      const pK = safeNum(ens.precipitation?.[ki], 0) * 12 + safeNum(ens.precipProbPct?.[ki], 0) * 0.25 + safeNum(ens.wind_gusts_10m?.[ki], 15) * 0.4;
      if (pK < bestPen) {
        bestPen = pK;
        bestOff = k;
      }
    }
    const bestTime = ens.times[analysis.nowIdx + bestOff]?.slice(11, 16) || '--:--';

    let label = 'İdeal Koşullar';
    let tone = 'good';
    let summary = `Yürüyüş, bisiklet ve ulaşım için çok elverişli. En konforlu saat ~${bestTime}.`;
    if (score < 45) {
      label = 'Zorlu / Riskli';
      tone = 'danger';
      summary = `Yağış (%${Math.round(pop)}), hamle (${ui.fmtSpeed(gust)}) veya buzlanma (%${blackIce}) nedeniyle tedbirli olun.`;
    } else if (score < 72) {
      label = 'Orta Konfor';
      tone = 'warn';
      summary = `Dışarı çıkılabilir ancak hava koşullarına göre tedbir alın. En uygun pencere: ${bestTime}.`;
    }

    return {
      score,
      label,
      tone,
      badge: `${score}/100 • ${label}`,
      pop: Math.round(pop),
      gustStr: ui.fmtSpeed(gust),
      blackIce: Math.round(blackIce),
      bestTime,
      summary
    };
  },

  render(d) {
    const col = d.score >= 72 ? '#34d399' : d.score >= 45 ? '#fbbf24' : '#f43f5e';
    const r = 24;
    const circ = Math.PI * r;
    const dash = (d.score / 100) * circ;
    return `
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:6px">
        <svg width="74" height="44" viewBox="0 0 74 44" style="flex-shrink:0">
          <path d="M 13 38 A 24 24 0 0 1 61 38" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="5.5" stroke-linecap="round"/>
          <path d="M 13 38 A 24 24 0 0 1 61 38" fill="none" stroke="${col}" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"/>
          <text x="37" y="34" text-anchor="middle" fill="#ffffff" font-size="13" font-weight="700">${d.score}</text>
        </svg>
        <div class="plugin-kpi-row" style="flex:1">
          <div><span>Yağış</span><strong>%${d.pop}</strong></div>
          <div><span>Hamle</span><strong>${d.gustStr}</strong></div>
          <div><span>En İyi</span><strong>${d.bestTime}</strong></div>
        </div>
      </div>
      <p class="plugin-note">${d.summary}</p>
    `;
  }
};

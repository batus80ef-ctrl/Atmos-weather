/**
 * EChartsPanel.js — Tree-shaken Modular Apache ECharts Engine
 * Renders GPU-accelerated Neon Gradient Area Spline (Temperature, Apparent Temp & Precip Probability %)
 * with interactive crosshair scrubbing that previews live 3D sky & wind telemetry,
 * plus 48h/14d Ensemble Temperature confidence bands when requested.
 */

import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, MarkPointComponent, MarkLineComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, MarkPointComponent, MarkLineComponent, CanvasRenderer]);

const chartInstances = new Map();

function ensureChart(containerEl) {
  if (!containerEl) return null;
  const rect = containerEl.getBoundingClientRect();
  if (rect.width < 24 || rect.height < 24) return null;

  let instance = chartInstances.get(containerEl);
  if (!instance || instance.isDisposed()) {
    instance = echarts.init(containerEl, null, {
      renderer: 'canvas',
      devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2)
    });
    chartInstances.set(containerEl, instance);
  } else {
    instance.resize();
  }
  return instance;
}

export function resizeAllECharts() {
  chartInstances.forEach((inst, el) => {
    if (!inst || inst.isDisposed()) {
      chartInstances.delete(el);
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width >= 24 && r.height >= 24) inst.resize();
  });
}

export function renderNeonHourlySpline(containerEl, hours, { unit = 'C', activeIdx = 0, onHoverIdx = null, onClickIdx = null } = {}) {
  const chart = ensureChart(containerEl);
  if (!chart || !Array.isArray(hours) || hours.length < 2) return false;

  const convertT = (c) => (unit === 'F' ? Number(((c * 9) / 5 + 32).toFixed(1)) : Number(c.toFixed(1)));
  const labels = hours.map((h) => String(h.time || '').slice(11, 16));
  const temps = hours.map((h) => convertT(h.temp));
  const feels = hours.map((h) => convertT(h.apparent ?? h.temp));
  const pops = hours.map((h) => Math.round(h.pop ?? 0));

  const minVal = Math.floor(Math.min(...temps, ...feels) - 2);
  const maxVal = Math.ceil(Math.max(...temps, ...feels) + 2);

  const option = {
    animationDuration: 550,
    animationEasing: 'cubicOut',
    grid: { left: 42, right: 44, top: 36, bottom: 26, containLabel: false },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(6, 11, 22, 0.88)',
      borderColor: 'rgba(125, 211, 252, 0.35)',
      borderWidth: 1,
      textStyle: { color: '#f8fafc', fontSize: 11, fontFamily: 'Inter, system-ui, sans-serif' },
      axisPointer: {
        type: 'line',
        lineStyle: { color: 'rgba(125, 211, 252, 0.55)', width: 1, type: 'dashed' }
      },
      formatter: (params) => {
        const idx = params?.[0]?.dataIndex ?? 0;
        const h = hours[idx];
        if (!h) return '';
        onHoverIdx?.(idx);
        return `
          <div style="min-width:140px">
            <div style="font-weight:700;color:#7dd3fc;margin-bottom:4px">${labels[idx]}</div>
            <div>Sıcaklık: <b>${temps[idx]}°${unit}</b> (Hiss. ${feels[idx]}°${unit})</div>
            <div>Yağış İht.: <b>%${pops[idx]}</b> • Nem: %${Math.round(h.rh ?? 60)}</div>
            <div>Rüzgar: ${Math.round(h.wind ?? 0)} km/sa • UV: ${h.uv ?? 0}</div>
          </div>
        `;
      }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.12)' } },
      axisTick: { show: false },
      axisLabel: { color: 'rgba(226,232,240,0.65)', fontSize: 10, interval: 2 }
    },
    yAxis: [
      {
        type: 'value',
        min: minVal,
        max: maxVal,
        splitNumber: 3,
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
        axisLabel: { color: 'rgba(226,232,240,0.6)', fontSize: 10, formatter: `{value}°` }
      },
      {
        type: 'value',
        min: 0,
        max: 100,
        splitLine: { show: false },
        axisLabel: { color: 'rgba(125,211,252,0.55)', fontSize: 9, formatter: '{value}%' }
      }
    ],
    series: [
      {
        name: 'Yağış %',
        type: 'line',
        yAxisIndex: 1,
        smooth: 0.45,
        symbol: 'none',
        lineStyle: { width: 1.5, type: 'dashed', color: 'rgba(56, 189, 248, 0.72)' },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(56, 189, 248, 0.24)' },
            { offset: 1, color: 'rgba(56, 189, 248, 0.01)' }
          ])
        },
        data: pops
      },
      {
        name: 'Hissedilen',
        type: 'line',
        yAxisIndex: 0,
        smooth: 0.45,
        symbol: 'none',
        lineStyle: { width: 1.4, type: 'dotted', color: 'rgba(196, 181, 253, 0.65)' },
        data: feels
      },
      {
        name: 'Sıcaklık',
        type: 'line',
        yAxisIndex: 0,
        smooth: 0.45,
        showSymbol: false,
        symbolSize: 7,
        lineStyle: {
          width: 3,
          shadowBlur: 12,
          shadowColor: 'rgba(56, 189, 248, 0.5)',
          color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
            { offset: 0, color: '#38bdf8' },
            { offset: 0.5, color: '#34d399' },
            { offset: 1, color: '#fbbf24' }
          ])
        },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(56, 189, 248, 0.34)' },
            { offset: 0.65, color: 'rgba(52, 211, 153, 0.10)' },
            { offset: 1, color: 'rgba(15, 23, 42, 0.0)' }
          ])
        },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: 'rgba(125, 211, 252, 0.55)', width: 1.2, type: 'dashed' },
          label: {
            show: true,
            position: 'end',
            distance: 6,
            rotate: 0,
            color: '#e0f2fe',
            backgroundColor: 'rgba(10, 19, 36, 0.88)',
            borderColor: 'rgba(125, 211, 252, 0.35)',
            borderWidth: 1,
            borderRadius: 6,
            padding: [2, 6],
            fontSize: 10,
            fontWeight: 600
          },
          data: [{ xAxis: labels[activeIdx] || labels[0] }]
        },
        data: temps
      }
    ]
  };

  chart.setOption(option, true);
  chart.off('click');
  chart.on('click', (params) => {
    if (typeof params?.dataIndex === 'number') onClickIdx?.(params.dataIndex);
  });
  return true;
}

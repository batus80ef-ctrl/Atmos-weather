/**
 * @file visuals/AtmosphereRenderer.js
 * Cinematic multi-layer atmospheric Hero Canvas renderer:
 * - Rayleigh/Mie sky transitions & crepuscular sunbeams
 * - Twinkling starfield & true lunar phase rendering
 * - 3 parallax cloud layers (low / mid / high)
 * - Layered mountain ridge / skyline silhouette reactive to elevation & snowpack
 * - Wind-sensitive snow (fluffy vs horizontal blizzard) & rain particles
 * - Dynamic bottom-edge snowpack accumulation, frost vignette, ground fog & lightning
 */

import { clamp } from '../services/weatherService.js';

export class AtmosphereRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.rafId = null;
    this.lastTs = 0;
    this.paused = false;
    this.inViewport = true;
    this.isScrolling = false;
    this.isMobile = false;
    this.frameIntervalMs = 1000 / 28;
    this._scrollTimer = null;

    this.state = {
      sunAltDeg: -12,
      sunAzDeg: 180,
      moonAltDeg: 38,
      phaseFrac: 0.35,
      cloudLow: 30,
      cloudMid: 40,
      cloudHigh: 50,
      windKmh: 16,
      windDirDeg: 240,
      precipMm: 0,
      snowFraction: 0,
      crystalType: '',
      netSnowDepthCm: 0,
      visibilityM: 18000,
      cape: 0,
      tempC: 4,
      elevationM: 50,
      inversion: false
    };

    this.stars = Array.from({ length: 140 }, (_, i) => ({
      x: Math.random(),
      y: Math.random() * 0.72,
      r: 0.5 + (i % 3) * 0.55,
      phase: Math.random() * Math.PI * 2,
      speed: 0.8 + Math.random() * 1.8
    }));

    this.clouds = [];
    this._initClouds();

    this.particles = [];
    this._initParticles(190);

    this.lightningAlpha = 0;
    this.lightningTimer = 2.5;
    this.boltPoints = [];

    this._resizeHandler = () => this.resize();
    window.addEventListener('resize', this._resizeHandler);

    this._scrollHandler = () => {
      this.isScrolling = true;
      clearTimeout(this._scrollTimer);
      this._scrollTimer = setTimeout(() => {
        this.isScrolling = false;
      }, 140);
    };
    window.addEventListener('scroll', this._scrollHandler, { passive: true });

    this._visHandler = () => {
      if (document.hidden) {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      } else if (this.inViewport && !this.rafId) {
        this.lastTs = 0;
        this.start();
      }
    };
    document.addEventListener('visibilitychange', this._visHandler);

    if (typeof IntersectionObserver !== 'undefined') {
      this._io = new IntersectionObserver(
        (entries) => {
          this.inViewport = entries[0]?.isIntersecting ?? true;
          if (!this.inViewport) {
            if (this.rafId) {
              cancelAnimationFrame(this.rafId);
              this.rafId = null;
            }
          } else if (!document.hidden && !this.rafId) {
            this.lastTs = 0;
            this.start();
          }
        },
        { threshold: 0.05 }
      );
      this._io.observe(this.canvas);
    }

    this.resize();
  }

  _initClouds() {
    this.clouds = [];
    const layers = [
      { layer: 'high', count: 10, yMin: 0.08, yMax: 0.28, scale: 1.35, speed: 6 },
      { layer: 'mid', count: 12, yMin: 0.18, yMax: 0.44, scale: 1.05, speed: 13 },
      { layer: 'low', count: 14, yMin: 0.32, yMax: 0.62, scale: 0.9, speed: 24 }
    ];
    layers.forEach((cfg) => {
      for (let i = 0; i < cfg.count; i++) {
        this.clouds.push({
          layer: cfg.layer,
          x: Math.random(),
          y: cfg.yMin + Math.random() * (cfg.yMax - cfg.yMin),
          w: (130 + Math.random() * 160) * cfg.scale,
          h: (38 + Math.random() * 44) * cfg.scale,
          baseSpeed: cfg.speed * (0.8 + Math.random() * 0.45),
          seed: Math.random() * 10
        });
      }
    });
  }

  _initParticles(count) {
    this.particles = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      size: 1.2 + Math.random() * 3.0,
      speedY: 0.5 + Math.random() * 0.7,
      wobble: Math.random() * Math.PI * 2
    }));
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  resize() {
    if (!this.canvas) return;
    const isFixedFull = window.getComputedStyle(this.canvas).position === 'fixed';
    const rect = !isFixedFull && this.canvas.parentElement
      ? this.canvas.parentElement.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.width = Math.max(320, rect.width || window.innerWidth);
    this.height = Math.max(240, rect.height || window.innerHeight);
    this.isMobile = this.width < 768;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  updateState(nextState) {
    Object.assign(this.state, nextState);
  }

  start() {
    if (this.rafId || document.hidden || !this.inViewport) return;
    const tick = (ts) => {
      if (document.hidden || !this.inViewport) {
        this.rafId = null;
        return;
      }
      if (!this.isScrolling && (!this.lastTs || ts - this.lastTs >= this.frameIntervalMs)) {
        const dt = this.lastTs ? Math.min(0.06, (ts - this.lastTs) / 1000) : 0.036;
        this.lastTs = ts;
        this.render(this.paused ? 0 : dt, ts / 1000);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this._io) this._io.disconnect();
    clearTimeout(this._scrollTimer);
    document.removeEventListener('visibilitychange', this._visHandler);
    window.removeEventListener('resize', this._resizeHandler);
    window.removeEventListener('scroll', this._scrollHandler);
  }

  _skyColors(sunAlt, overcastFrac) {
    let top, mid, hor;
    if (sunAlt < -8) {
      // Astronomical Night (Apple Weather deep midnight indigo)
      top = [6, 11, 28];
      mid = [12, 22, 52];
      hor = [20, 38, 76];
    } else if (sunAlt < 0) {
      // Blue Hour / Civil Twilight
      const t = clamp((sunAlt + 8) / 8, 0, 1);
      top = [6 + t * 22, 11 + t * 26, 28 + t * 68];
      mid = [12 + t * 48, 22 + t * 42, 52 + t * 76];
      hor = [20 + t * 140, 38 + t * 62, 76 + t * 62];
    } else if (sunAlt < 10) {
      // Golden Hour
      const t = clamp(sunAlt / 10, 0, 1);
      top = [26 + t * 14, 46 + t * 46, 108 + t * 66];
      mid = [64 + t * 12, 82 + t * 52, 148 + t * 62];
      hor = [206 - t * 48, 128 + t * 46, 118 + t * 92];
    } else {
      // Clear Apple Weather Azure Daytime
      const t = clamp((sunAlt - 10) / 35, 0, 1);
      top = [22 + t * 12, 82 + t * 34, 162 + t * 48];
      mid = [52 + t * 22, 126 + t * 38, 204 + t * 32];
      hor = [118 + t * 22, 174 + t * 28, 232 + t * 14];
    }

    const dim = clamp(overcastFrac * 0.65, 0, 0.70);
    const blendSlate = (rgb, target) => rgb.map((c, idx) => Math.round(c * (1 - dim) + target[idx] * dim));
    const sTop = blendSlate(top, [22, 30, 44]);
    const sMid = blendSlate(mid, [36, 48, 68]);
    const sHor = blendSlate(hor, [54, 68, 90]);

    return {
      top: `rgb(${sTop.join(',')})`,
      mid: `rgb(${sMid.join(',')})`,
      hor: `rgb(${sHor.join(',')})`
    };
  }

  _drawCelestial(ctx, w, h, timeSec) {
    const { sunAltDeg, sunAzDeg, moonAltDeg, phaseFrac, cloudLow, cloudMid } = this.state;
    const cloudBlock = clamp(Math.max(cloudLow, cloudMid) / 100, 0, 0.92);

    if (sunAltDeg < 3) {
      const starVis = clamp((3 - sunAltDeg) / 12, 0, 1) * (1 - cloudBlock * 0.85);
      if (starVis > 0.04) {
        const starStep = this.isMobile ? 2 : 1;
        for (let si = 0; si < this.stars.length; si += starStep) {
          const s = this.stars[si];
          const twinkle = 0.55 + 0.45 * Math.sin(timeSec * s.speed + s.phase);
          ctx.fillStyle = `rgba(226, 238, 255, ${(starVis * twinkle * 0.85).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    if (moonAltDeg > -4) {
      const mx = w * (0.2 + 0.6 * clamp((phaseFrac + 0.15) % 1, 0.1, 0.9));
      const my = h * clamp(0.74 - (moonAltDeg / 75) * 0.60, 0.12, 0.76);
      const mr = 18;
      const moonAlpha = clamp((1 - cloudBlock * 0.82) * (sunAltDeg > 10 ? 0.25 : 0.95), 0.1, 1);

      ctx.save();
      ctx.globalAlpha = moonAlpha;
      const glow = ctx.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 3.8);
      glow.addColorStop(0, 'rgba(200, 224, 255, 0.34)');
      glow.addColorStop(1, 'rgba(200, 224, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(mx, my, mr * 3.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(20, 30, 50, 0.85)';
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#e8f1ff';
      ctx.beginPath();
      const waxing = phaseFrac <= 0.5;
      ctx.arc(mx, my, mr, -Math.PI / 2, Math.PI / 2, !waxing);
      const termOffset = Math.cos(phaseFrac * 2 * Math.PI) * mr;
      ctx.ellipse(mx, my, Math.abs(termOffset), mr, 0, Math.PI / 2, -Math.PI / 2, waxing ? termOffset < 0 : termOffset > 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    if (sunAltDeg > -5) {
      const sx = w * clamp((sunAzDeg - 60) / 240, 0.12, 0.88);
      const sy = h * clamp(0.84 - (sunAltDeg / 65) * 0.72, 0.10, 0.88);
      const sunAlpha = clamp((sunAltDeg + 5) / 10, 0, 1) * (1 - cloudBlock * 0.78);
      if (sunAlpha > 0.03) {
        ctx.save();
        ctx.globalAlpha = sunAlpha;
        const warm = sunAltDeg < 12;

        // Crepuscular sunbeams
        if (cloudBlock > 0.15 && cloudBlock < 0.8) {
          for (let r = -2; r <= 2; r++) {
            const beamGrad = ctx.createLinearGradient(sx, sy, sx + r * 95, h);
            beamGrad.addColorStop(0, warm ? 'rgba(255, 200, 110, 0.16)' : 'rgba(220, 240, 255, 0.12)');
            beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
            ctx.fillStyle = beamGrad;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + r * 95 - 24, h);
            ctx.lineTo(sx + r * 95 + 24, h);
            ctx.closePath();
            ctx.fill();
          }
        }

        const halo = ctx.createRadialGradient(sx, sy, 6, sx, sy, 120);
        halo.addColorStop(0, warm ? 'rgba(255, 220, 140, 0.95)' : 'rgba(255, 248, 220, 0.95)');
        halo.addColorStop(0.25, warm ? 'rgba(255, 145, 75, 0.42)' : 'rgba(185, 222, 255, 0.35)');
        halo.addColorStop(1, 'rgba(255, 160, 80, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(sx, sy, 120, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = warm ? '#ffd480' : '#fff8e7';
        ctx.beginPath();
        ctx.arc(sx, sy, 17, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _drawTerrainSilhouette(ctx, w, h) {
    const { elevationM, netSnowDepthCm, tempC } = this.state;
    const isHighland = elevationM >= 450;
    const ampScale = isHighland ? 1.0 : 0.45;
    const hasSnowCaps = netSnowDepthCm >= 1 || (elevationM >= 1100 && tempC <= 3);

    // Far ridge
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 28) {
      const ridgeY = h - (44 + Math.sin(x * 0.008 + 0.8) * 24 + Math.cos(x * 0.019) * 14) * ampScale;
      ctx.lineTo(x, ridgeY);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(12, 22, 42, 0.72)';
    ctx.fill();

    // Near ridge
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 22) {
      const ridgeY = h - (26 + Math.sin(x * 0.013 + 2.4) * 16 + Math.cos(x * 0.027) * 9) * ampScale;
      ctx.lineTo(x, ridgeY);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = hasSnowCaps ? 'rgba(24, 39, 66, 0.88)' : 'rgba(8, 15, 30, 0.86)';
    ctx.fill();

    if (hasSnowCaps) {
      ctx.strokeStyle = 'rgba(224, 242, 254, 0.35)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawClouds(ctx, w, h, dt) {
    const { cloudHigh, cloudMid, cloudLow, windKmh, sunAltDeg } = this.state;
    const dirSign = this.state.windDirDeg > 180 ? 1 : -1;
    const windFactor = clamp(windKmh / 22, 0.25, 3.2);
    const isDay = sunAltDeg > 0;

    const layerMap = {
      high: { cov: cloudHigh, color: isDay ? [210, 226, 248] : [62, 82, 118], alphaMax: 0.34 },
      mid: { cov: cloudMid, color: isDay ? [172, 192, 218] : [44, 58, 86], alphaMax: 0.50 },
      low: { cov: cloudLow, color: isDay ? [122, 138, 164] : [26, 36, 56], alphaMax: 0.72 }
    };

    this.clouds.forEach((c, cIdx) => {
      if (this.isMobile && cIdx % 2 === 1) return;
      const cfg = layerMap[c.layer];
      c.x += dirSign * (c.baseSpeed * windFactor * dt) / w;
      if (c.x > 1.25) c.x = -0.25;
      if (c.x < -0.25) c.x = 1.25;

      const covFrac = clamp(cfg.cov / 100, 0, 1);
      if (covFrac < 0.04) return;

      const cx = c.x * w;
      const cy = c.y * h;
      const alpha = covFrac * cfg.alphaMax + this.lightningAlpha * 0.28;

      ctx.save();
      const grad = ctx.createRadialGradient(cx, cy - c.h * 0.15, c.h * 0.2, cx, cy, c.w * 0.6);
      grad.addColorStop(0, `rgba(${cfg.color.join(',')}, ${clamp(alpha, 0, 0.92).toFixed(3)})`);
      grad.addColorStop(0.65, `rgba(${cfg.color.join(',')}, ${(alpha * 0.55).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${cfg.color.join(',')}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, c.w * 0.6, c.h * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  _drawPrecipitation(ctx, w, h, dt, timeSec) {
    const { precipMm, snowFraction, windKmh, windDirDeg, crystalType } = this.state;
    if (precipMm < 0.03) return;

    const isSnow = snowFraction >= 0.38;
    const intensity = clamp(precipMm / 4.5, 0.18, 1.0);
    const activeCount = Math.floor(this.particles.length * intensity * (this.isMobile ? 0.5 : 1));
    const dirSign = windDirDeg > 180 ? 1 : -1;
    const windPx = dirSign * clamp(windKmh * 6.5, 10, 420);
    const cLower = String(crystalType || '').toLowerCase();
    const isDendrite = cLower.includes('dendrit');
    const isColumn = cLower.includes('sütun') || cLower.includes('iğne');
    const isGraupel = cLower.includes('graupel') || cLower.includes('bulgur');

    ctx.save();
    for (let i = 0; i < activeCount; i++) {
      const p = this.particles[i];
      if (isSnow) {
        const speedBoost = isGraupel ? 1.85 : isDendrite ? 0.78 : 1.0;
        const fallSpeed = (48 + p.speedY * 55 + clamp(windKmh, 0, 80) * 0.9) * speedBoost;
        const swayAmp = isGraupel ? 6 : isDendrite ? 36 : 24;
        const sway = windKmh < 24 ? Math.sin(timeSec * 2.1 + p.wobble) * swayAmp : 0;
        p.y += (fallSpeed * dt) / h;
        p.x += ((windPx * 0.72 + sway) * dt) / w;
      } else {
        const fallSpeed = 460 + p.speedY * 260;
        p.y += (fallSpeed * dt) / h;
        p.x += ((windPx * 0.45) * dt) / w;
      }

      if (p.y > 1.02) { p.y = -0.02; p.x = Math.random(); }
      if (p.x > 1.05) p.x = -0.05;
      if (p.x < -0.05) p.x = 1.05;

      const px = p.x * w;
      const py = p.y * h;

      if (isSnow) {
        const alpha = (0.58 + intensity * 0.35).toFixed(2);
        if (isDendrite && windKmh <= 35 && i % 3 === 0) {
          // 6-pointed Nakaya star dendrite crystal
          const r = p.size * 1.9;
          ctx.strokeStyle = `rgba(240, 249, 255, ${alpha})`;
          ctx.lineWidth = 1;
          for (let arm = 0; arm < 3; arm++) {
            const ang = (arm * Math.PI) / 3 + p.wobble + timeSec * 0.5;
            const dx = Math.cos(ang) * r;
            const dy = Math.sin(ang) * r;
            ctx.beginPath();
            ctx.moveTo(px - dx, py - dy);
            ctx.lineTo(px + dx, py + dy);
            ctx.stroke();
          }
        } else if (isColumn && windKmh <= 35) {
          // Needle / Column crystal
          ctx.strokeStyle = `rgba(232, 244, 255, ${alpha})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + dirSign * 2, py + p.size * 2.2);
          ctx.stroke();
        } else {
          const rad = isGraupel ? p.size * 1.25 : (windKmh > 35 ? p.size * 0.85 : p.size * 1.15);
          ctx.fillStyle = isGraupel ? `rgba(255, 255, 255, 0.92)` : `rgba(236, 246, 255, ${alpha})`;
          ctx.beginPath();
          if (windKmh > 35) {
            ctx.ellipse(px, py, rad * 2.2, rad * 0.75, dirSign * 0.28, 0, Math.PI * 2);
          } else {
            ctx.arc(px, py, rad, 0, Math.PI * 2);
          }
          ctx.fill();
        }
      } else {
        const slantX = windPx * 0.025;
        ctx.strokeStyle = `rgba(147, 197, 253, ${(0.38 + intensity * 0.38).toFixed(2)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + slantX, py + 13 + p.size * 2.5);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawSnowGroundAndFog(ctx, w, h, timeSec) {
    const { netSnowDepthCm, visibilityM, inversion, tempC } = this.state;

    if (visibilityM < 6000 || inversion) {
      const fogStrength = clamp(Math.max((6000 - visibilityM) / 5500, inversion ? 0.42 : 0), 0, 0.72);
      const fogGrad = ctx.createLinearGradient(0, h * 0.55, 0, h);
      fogGrad.addColorStop(0, 'rgba(186, 204, 228, 0)');
      fogGrad.addColorStop(1, `rgba(186, 204, 228, ${(fogStrength * 0.45).toFixed(3)})`);
      ctx.fillStyle = fogGrad;
      ctx.fillRect(0, h * 0.55, w, h * 0.45);
    }

    if (netSnowDepthCm > 0.2) {
      const driftHeight = clamp(7 + Math.sqrt(netSnowDepthCm) * 5.2, 7, 46);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 24) {
        const wave = Math.sin(x * 0.015 + 1.2) * 3.5 + Math.cos(x * 0.032) * 2.0;
        ctx.lineTo(x, h - driftHeight + wave);
      }
      ctx.lineTo(w, h);
      ctx.closePath();

      const snowGrad = ctx.createLinearGradient(0, h - driftHeight, 0, h);
      snowGrad.addColorStop(0, 'rgba(236, 245, 255, 0.94)');
      snowGrad.addColorStop(1, 'rgba(186, 212, 240, 0.98)');
      ctx.fillStyle = snowGrad;
      ctx.fill();

      const shimmerX = ((timeSec * 40) % (w + 100)) - 50;
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.fillRect(shimmerX, h - driftHeight * 0.65, 3, 1.5);
      ctx.restore();
    }

    // Subtle icy frost edge glow when freezing
    if (tempC <= -2) {
      const frostAlpha = clamp((-tempC - 1) / 14, 0.05, 0.25);
      const frostVig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.45, w / 2, h / 2, Math.max(w, h) * 0.72);
      frostVig.addColorStop(0, 'rgba(186, 230, 253, 0)');
      frostVig.addColorStop(1, `rgba(186, 230, 253, ${frostAlpha.toFixed(2)})`);
      ctx.fillStyle = frostVig;
      ctx.fillRect(0, 0, w, h);
    }
  }

  _drawLightning(ctx, w, h, dt) {
    const { cape, precipMm } = this.state;
    if (cape >= 400 && precipMm > 0.1 && dt > 0) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningAlpha = 0.85;
        this.lightningTimer = clamp(4.5 - cape / 450, 1.2, 5.5) + Math.random() * 2.5;
        const startX = w * (0.15 + Math.random() * 0.7);
        const pts = [{ x: startX, y: h * 0.22 }];
        let cx = startX;
        let cy = h * 0.22;
        while (cy < h * 0.88) {
          cx += (Math.random() - 0.5) * 46;
          cy += 18 + Math.random() * 26;
          pts.push({ x: cx, y: cy });
        }
        this.boltPoints = pts;
      }
    }

    if (this.lightningAlpha > 0.02) {
      ctx.save();
      ctx.fillStyle = `rgba(210, 232, 255, ${(this.lightningAlpha * 0.28).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);

      if (this.boltPoints.length > 1) {
        ctx.strokeStyle = `rgba(240, 249, 255, ${this.lightningAlpha.toFixed(2)})`;
        ctx.lineWidth = 2.2;
        ctx.shadowColor = '#60a5fa';
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.moveTo(this.boltPoints[0].x, this.boltPoints[0].y);
        for (let i = 1; i < this.boltPoints.length; i++) {
          ctx.lineTo(this.boltPoints[i].x, this.boltPoints[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
      if (dt > 0) this.lightningAlpha *= Math.pow(0.06, dt);
    }
  }

  render(dt, timeSec) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (!ctx || !w || !h) return;

    const overcast = clamp(
      Math.max(this.state.cloudLow, this.state.cloudMid * 0.85, this.state.cloudHigh * 0.5) / 100,
      0,
      1
    );
    const sky = this._skyColors(this.state.sunAltDeg, overcast);

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, sky.top);
    grad.addColorStop(0.55, sky.mid);
    grad.addColorStop(1, sky.hor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    this._drawCelestial(ctx, w, h, timeSec);
    this._drawClouds(ctx, w, h, dt);
    this._drawTerrainSilhouette(ctx, w, h);
    this._drawLightning(ctx, w, h, dt);
    this._drawPrecipitation(ctx, w, h, dt, timeSec);
    this._drawSnowGroundAndFog(ctx, w, h, timeSec);
  }
}

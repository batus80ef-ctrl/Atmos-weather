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
  constructor(canvas, webglCanvas = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.webglCanvas = webglCanvas || document.getElementById('atmosphere-webgl-canvas');
    this.gl = null;
    this.glProgram = null;
    this.glUniforms = {};
    this.webglReady = false;
    this.webglLost = false;
    this.viewportLocked = false;
    this._lockedRect = null;
    this.rafId = null;
    this.lastTs = 0;
    this.paused = false;
    this.reducedMotionMode = 'auto';
    this.osReducedMotion = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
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
    this._initParticles(210);

    this.splashes = [];
    this._cardRims = [];
    this._lastRimScanTs = 0;

    this.lightningAlpha = 0;
    this.lightningTimer = 2.5;
    this.boltPoints = [];
    this.boltBranches = [];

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
      } else {
        if (this.webglCanvas && this.gl && (this.gl.isContextLost?.() || this.webglLost)) {
          this._attemptWebGLRestore();
        }
        if (this.inViewport && !this.rafId) {
          this.lastTs = 0;
          this.start();
        }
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

    this._initWebGLSky();
    this.resize();
  }

  _initWebGLSky() {
    if (!this.webglCanvas) return;

    this._onContextLost = (e) => {
      e.preventDefault();
      this.webglLost = true;
      this.webglReady = false;
      this.glProgram = null;
      this._enableCssSkyFallback(true);
    };

    this._onContextRestored = () => {
      this.webglLost = false;
      const ok = this._compileWebGLShaderProgram();
      this.webglReady = ok;
      if (ok) {
        this._enableCssSkyFallback(false);
        this._resizeWebGL();
        this._renderWebGLSky(performance.now() / 1000);
      } else {
        this._enableCssSkyFallback(true);
      }
    };

    this.webglCanvas.addEventListener('webglcontextlost', this._onContextLost, false);
    this.webglCanvas.addEventListener('webglcontextrestored', this._onContextRestored, false);

    try {
      this.gl = this.webglCanvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'low-power'
      });
    } catch {
      this.gl = null;
    }

    if (!this.gl || this.gl.isContextLost()) {
      this._enableCssSkyFallback(true);
      return;
    }

    this.webglReady = this._compileWebGLShaderProgram();
    this._enableCssSkyFallback(!this.webglReady);
  }

  _attemptWebGLRestore() {
    if (!this.gl) return;
    if (!this.gl.isContextLost()) {
      const ok = this._compileWebGLShaderProgram();
      this.webglReady = ok;
      this.webglLost = !ok;
      this._enableCssSkyFallback(!ok);
      if (ok) this._resizeWebGL();
      return;
    }
    this._enableCssSkyFallback(true);
    try {
      const ext = this.gl.getExtension('WEBGL_lose_context');
      if (ext && typeof ext.restoreContext === 'function') {
        ext.restoreContext();
      }
    } catch {
      // Hardware declined context restore; layered CSS gradient remains active
    }
  }

  _compileWebGLShaderProgram() {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return false;

    const vsSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec2 vUv;
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHor;
      uniform vec2 uSunUv;
      uniform float uSunIntensity;
      uniform float uTime;
      void main() {
        float y = clamp(vUv.y, 0.0, 1.0);
        vec3 col = y > 0.45
          ? mix(uMid, uTop, smoothstep(0.45, 1.0, y))
          : mix(uHor, uMid, smoothstep(0.0, 0.45, y));
        float dist = distance(vUv, uSunUv);
        float glow = exp(-dist * 3.6) * uSunIntensity;
        col += vec3(1.0, 0.72, 0.42) * glow * 0.28;
        float subtleWave = sin(vUv.x * 5.0 + uTime * 0.12) * 0.008;
        gl_FragColor = vec4(clamp(col + subtleWave, 0.0, 1.0), 1.0);
      }
    `;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return false;

    const prog = gl.createProgram();
    if (!prog) return false;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    this.glProgram = prog;
    this.glUniforms = {
      uTop: gl.getUniformLocation(prog, 'uTop'),
      uMid: gl.getUniformLocation(prog, 'uMid'),
      uHor: gl.getUniformLocation(prog, 'uHor'),
      uSunUv: gl.getUniformLocation(prog, 'uSunUv'),
      uSunIntensity: gl.getUniformLocation(prog, 'uSunIntensity'),
      uTime: gl.getUniformLocation(prog, 'uTime')
    };
    return true;
  }

  _enableCssSkyFallback(active) {
    document.body?.classList.toggle('sky-css-fallback-active', Boolean(active));
    if (this.webglCanvas) {
      this.webglCanvas.style.opacity = active ? '0' : '1';
    }
    if (active) {
      const overcast = clamp(
        Math.max(this.state.cloudLow, this.state.cloudMid * 0.85, this.state.cloudHigh * 0.5) / 100,
        0,
        1
      );
      this._syncCssFallback(this._skyColors(this.state.sunAltDeg, overcast));
    }
  }

  _syncCssFallback(sky) {
    const root = document.documentElement;
    if (!root) return;
    root.style.setProperty('--sky-fallback-top', sky.top);
    root.style.setProperty('--sky-fallback-mid', sky.mid);
    root.style.setProperty('--sky-fallback-hor', sky.hor);
  }

  _resizeWebGL() {
    if (!this.webglCanvas || !this.gl || !this.width || !this.height) return;
    const baseDpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const webglDpr = Math.max(0.5, baseDpr * 0.5);
    this.webglCanvas.width = Math.max(160, Math.floor(this.width * webglDpr));
    this.webglCanvas.height = Math.max(120, Math.floor(this.height * webglDpr));
    this.gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
  }

  _renderWebGLSky(timeSec, sky) {
    const gl = this.gl;
    if (!gl || !this.webglReady || !this.glProgram || gl.isContextLost()) return false;
    const rgb = sky?.rgb || { top: [12, 22, 52], mid: [22, 36, 72], hor: [34, 54, 96] };
    gl.useProgram(this.glProgram);
    gl.uniform3f(this.glUniforms.uTop, rgb.top[0] / 255, rgb.top[1] / 255, rgb.top[2] / 255);
    gl.uniform3f(this.glUniforms.uMid, rgb.mid[0] / 255, rgb.mid[1] / 255, rgb.mid[2] / 255);
    gl.uniform3f(this.glUniforms.uHor, rgb.hor[0] / 255, rgb.hor[1] / 255, rgb.hor[2] / 255);
    const sx = clamp((this.state.sunAzDeg - 60) / 240, 0.12, 0.88);
    const sy = 1 - clamp(0.84 - (this.state.sunAltDeg / 65) * 0.72, 0.10, 0.88);
    gl.uniform2f(this.glUniforms.uSunUv, sx, sy);
    const sunInt = this.state.sunAltDeg > -6 ? clamp((this.state.sunAltDeg + 6) / 20, 0, 1) : 0;
    gl.uniform1f(this.glUniforms.uSunIntensity, sunInt);
    gl.uniform1f(this.glUniforms.uTime, timeSec || 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  setViewportLock(locked) {
    if (locked && !this.viewportLocked) {
      const w = Math.max(320, window.innerWidth || this.width || 360);
      const h = Math.max(480, window.innerHeight || this.height || 720);
      this._lockedRect = { width: w, height: h };
      this.viewportLocked = true;
      if (this.canvas) {
        this.canvas.style.height = `${h}px`;
        this.canvas.style.bottom = 'auto';
      }
      if (this.webglCanvas) {
        this.webglCanvas.style.height = `${h}px`;
        this.webglCanvas.style.bottom = 'auto';
      }
    } else if (!locked && this.viewportLocked) {
      this.viewportLocked = false;
      this._lockedRect = null;
      if (this.canvas) {
        this.canvas.style.height = '';
        this.canvas.style.bottom = '';
      }
      if (this.webglCanvas) {
        this.webglCanvas.style.height = '';
        this.webglCanvas.style.bottom = '';
      }
      this.resize();
    }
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
    this.particles = Array.from({ length: count }, (_, i) => {
      const plane = i % 3;
      const depth = plane === 0 ? 0.52 : plane === 1 ? 0.85 : 1.32;
      return {
        x: Math.random(),
        y: Math.random(),
        depth,
        size: (1.1 + Math.random() * 2.6) * (0.7 + depth * 0.35),
        speedY: (0.55 + Math.random() * 0.65) * depth,
        wobble: Math.random() * Math.PI * 2
      };
    });
  }

  _refreshCardRims(nowMs) {
    if (nowMs - this._lastRimScanTs < 320 || typeof document === 'undefined') return;
    this._lastRimScanTs = nowMs;
    const cards = document.querySelectorAll('.tab-panel.active .glass-card');
    const rims = [];
    const maxH = this.height || window.innerHeight;
    for (let i = 0; i < cards.length && rims.length < 10; i++) {
      const r = cards[i].getBoundingClientRect();
      if (r.width > 60 && r.top > 24 && r.top < maxH - 20) {
        rims.push({ left: r.left + 12, right: r.right - 12, top: r.top });
      }
    }
    this._cardRims = rims;
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  isReducedMotion() {
    if (this.reducedMotionMode === 'on') return true;
    if (this.reducedMotionMode === 'off') return false;
    return Boolean(this.osReducedMotion);
  }

  setReducedMotion(mode) {
    this.reducedMotionMode = mode === 'on' || mode === 'off' ? mode : 'auto';
    const active = this.isReducedMotion();
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('reduced-motion', active);
    }
    if (active) {
      this.render(0, performance.now() / 1000);
    }
  }

  _syncAtmosphereMoodAttributes() {
    if (typeof document === 'undefined' || !document.body) return;
    const { sunAltDeg, sunAzDeg, cloudLow, cloudMid, precipMm, snowFraction, cape, visibilityM } = this.state;

    let timePhase = 'night';
    if (sunAltDeg >= 10) timePhase = 'day';
    else if (sunAltDeg >= -6) timePhase = sunAzDeg < 180 ? 'dawn' : 'sunset';

    let weatherMood = 'clear';
    if (cape >= 400 && precipMm >= 0.2) weatherMood = 'storm';
    else if (precipMm >= 0.15 && snowFraction >= 0.4) weatherMood = 'snow';
    else if (precipMm >= 0.15) weatherMood = 'rain';
    else if (visibilityM < 4500) weatherMood = 'fog';
    else if (Math.max(cloudLow, cloudMid) >= 65) weatherMood = 'cloudy';

    if (document.body.dataset.timePhase !== timePhase) {
      document.body.dataset.timePhase = timePhase;
    }
    if (document.body.dataset.weatherMood !== weatherMood) {
      document.body.dataset.weatherMood = weatherMood;
    }
  }

  resize() {
    if (!this.canvas || this.viewportLocked) return;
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
    this._resizeWebGL();
  }

  updateState(nextState) {
    Object.assign(this.state, nextState);
    this._syncAtmosphereMoodAttributes();
  }

  start() {
    if (this.rafId || document.hidden || !this.inViewport) return;
    this._syncAtmosphereMoodAttributes();
    const tick = (ts) => {
      if (document.hidden || !this.inViewport) {
        this.rafId = null;
        return;
      }
      const reduced = this.isReducedMotion();
      const targetInterval = reduced ? 250 : this.frameIntervalMs;
      if (!this.isScrolling && (!this.lastTs || ts - this.lastTs >= targetInterval)) {
        const dt = this.lastTs ? Math.min(0.06, (ts - this.lastTs) / 1000) : 0.036;
        this.lastTs = ts;
        this.render(this.paused || reduced ? 0 : dt, ts / 1000);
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
    if (this.webglCanvas) {
      this.webglCanvas.removeEventListener('webglcontextlost', this._onContextLost);
      this.webglCanvas.removeEventListener('webglcontextrestored', this._onContextRestored);
    }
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
      hor: `rgb(${sHor.join(',')})`,
      rgb: { top: sTop, mid: sMid, hor: sHor }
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

        // Volumetric animated crepuscular god rays
        if (cloudBlock < 0.82) {
          const rayCount = cloudBlock > 0.12 ? 5 : 3;
          for (let r = -Math.floor(rayCount / 2); r <= Math.floor(rayCount / 2); r++) {
            const sweep = Math.sin(timeSec * 0.22 + r * 0.9) * 28;
            const spread = r * 105 + sweep;
            const beamGrad = ctx.createLinearGradient(sx, sy, sx + spread, h * 0.88);
            beamGrad.addColorStop(0, warm ? 'rgba(255, 205, 118, 0.18)' : 'rgba(220, 242, 255, 0.13)');
            beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
            ctx.fillStyle = beamGrad;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + spread - 30, h * 0.9);
            ctx.lineTo(sx + spread + 30, h * 0.9);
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
    const activeCount = Math.floor(this.particles.length * intensity * (this.isMobile ? 0.52 : 1));
    const dirSign = windDirDeg > 180 ? 1 : -1;
    const windPx = dirSign * clamp(windKmh * 6.5, 10, 420);
    const cLower = String(crystalType || '').toLowerCase();
    const isDendrite = cLower.includes('dendrit');
    const isColumn = cLower.includes('sütun') || cLower.includes('iğne');
    const isGraupel = cLower.includes('graupel') || cLower.includes('bulgur');

    if (!isSnow && dt > 0 && !this.isMobile) {
      this._refreshCardRims(timeSec * 1000);
    }

    ctx.save();
    for (let i = 0; i < activeCount; i++) {
      const p = this.particles[i];
      const depth = p.depth || 1;
      const prevPy = p.y * h;
      if (isSnow) {
        const speedBoost = isGraupel ? 1.85 : isDendrite ? 0.78 : 1.0;
        const fallSpeed = (46 + p.speedY * 54 + clamp(windKmh, 0, 80) * 0.9 * depth) * speedBoost;
        const swayAmp = (isGraupel ? 6 : isDendrite ? 36 : 24) * depth;
        const sway = windKmh < 24 ? Math.sin(timeSec * 2.1 + p.wobble) * swayAmp : 0;
        p.y += (fallSpeed * dt) / h;
        p.x += ((windPx * 0.72 * depth + sway) * dt) / w;
      } else {
        const fallSpeed = 420 + p.speedY * 290;
        p.y += (fallSpeed * dt) / h;
        p.x += ((windPx * 0.45 * depth) * dt) / w;
      }

      if (p.y > 1.02) { p.y = -0.02; p.x = Math.random(); }
      if (p.x > 1.05) p.x = -0.05;
      if (p.x < -0.05) p.x = 1.05;

      const px = p.x * w;
      const py = p.y * h;

      // Card-top raindrop rebound splash
      if (!isSnow && dt > 0 && depth > 0.7 && this._cardRims.length > 0 && this.splashes.length < 28 && i % 4 === 0) {
        for (let ri = 0; ri < this._cardRims.length; ri++) {
          const rim = this._cardRims[ri];
          if (px >= rim.left && px <= rim.right && prevPy <= rim.top && py >= rim.top) {
            this.splashes.push({
              x: px,
              y: rim.top,
              vx: (Math.random() - 0.5) * 48,
              vy: -(24 + Math.random() * 34),
              life: 0.28
            });
            break;
          }
        }
      }

      if (isSnow) {
        const alpha = clamp((0.46 + intensity * 0.38) * (0.65 + depth * 0.3), 0.25, 0.95).toFixed(2);
        if (isDendrite && windKmh <= 35 && i % 3 === 0) {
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
          ctx.strokeStyle = `rgba(232, 244, 255, ${alpha})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + dirSign * 2, py + p.size * 2.2);
          ctx.stroke();
        } else {
          const rad = isGraupel ? p.size * 1.25 : (windKmh > 35 ? p.size * 0.85 : p.size * 1.15);
          ctx.fillStyle = isGraupel ? 'rgba(255, 255, 255, 0.92)' : `rgba(236, 246, 255, ${alpha})`;
          ctx.beginPath();
          if (windKmh > 35) {
            ctx.ellipse(px, py, rad * 2.2, rad * 0.75, dirSign * 0.28, 0, Math.PI * 2);
          } else {
            ctx.arc(px, py, rad, 0, Math.PI * 2);
          }
          ctx.fill();
        }
      } else {
        const slantX = windPx * 0.025 * depth;
        const streakLen = (10 + p.size * 2.8) * depth;
        const rainAlpha = clamp((0.28 + intensity * 0.36) * (0.6 + depth * 0.35), 0.18, 0.78).toFixed(2);
        ctx.strokeStyle = `rgba(147, 197, 253, ${rainAlpha})`;
        ctx.lineWidth = depth > 1 ? 1.45 : 0.95;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + slantX, py + streakLen);
        ctx.stroke();
      }
    }

    // Update & render card-rim splash droplets
    if (this.splashes.length > 0) {
      for (let si = this.splashes.length - 1; si >= 0; si--) {
        const sp = this.splashes[si];
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vy += 180 * dt;
        sp.life -= dt;
        if (sp.life <= 0) {
          this.splashes.splice(si, 1);
          continue;
        }
        ctx.fillStyle = `rgba(186, 230, 253, ${clamp(sp.life * 2.6, 0, 0.8).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 1.4, 0, Math.PI * 2);
        ctx.fill();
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
        this.lightningAlpha = 0.9;
        this.lightningTimer = clamp(4.5 - cape / 450, 1.2, 5.5) + Math.random() * 2.5;
        const startX = w * (0.15 + Math.random() * 0.7);
        const pts = [{ x: startX, y: h * 0.12 }];
        const branches = [];
        let cx = startX;
        let cy = h * 0.12;
        while (cy < h * 0.84) {
          cx += (Math.random() - 0.5) * 48;
          cy += 18 + Math.random() * 28;
          pts.push({ x: cx, y: cy });
          if (branches.length < 2 && cy > h * 0.28 && Math.random() < 0.45) {
            const b = [{ x: cx, y: cy }];
            let bx = cx;
            let by = cy;
            for (let k = 0; k < 4; k++) {
              bx += (Math.random() > 0.5 ? 1 : -1) * (16 + Math.random() * 22);
              by += 14 + Math.random() * 20;
              b.push({ x: bx, y: by });
            }
            branches.push(b);
          }
        }
        this.boltPoints = pts;
        this.boltBranches = branches;
      }
    }

    if (this.lightningAlpha > 0.02) {
      ctx.save();
      ctx.fillStyle = `rgba(210, 232, 255, ${(this.lightningAlpha * 0.30).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);

      if (this.boltPoints.length > 1) {
        ctx.strokeStyle = `rgba(244, 250, 255, ${this.lightningAlpha.toFixed(2)})`;
        ctx.lineWidth = 2.4;
        ctx.shadowColor = '#60a5fa';
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.moveTo(this.boltPoints[0].x, this.boltPoints[0].y);
        for (let i = 1; i < this.boltPoints.length; i++) {
          ctx.lineTo(this.boltPoints[i].x, this.boltPoints[i].y);
        }
        ctx.stroke();

        ctx.lineWidth = 1.25;
        this.boltBranches.forEach((b) => {
          ctx.beginPath();
          ctx.moveTo(b[0].x, b[0].y);
          for (let j = 1; j < b.length; j++) ctx.lineTo(b[j].x, b[j].y);
          ctx.stroke();
        });
      }
      ctx.restore();
      if (dt > 0) this.lightningAlpha *= Math.pow(0.05, dt);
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
    const renderedByWebGL = !this.webglLost && this._renderWebGLSky(timeSec, sky);

    if (renderedByWebGL) {
      ctx.clearRect(0, 0, w, h);
    } else {
      this._syncCssFallback(sky);
      this._enableCssSkyFallback(true);
      ctx.clearRect(0, 0, w, h);
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, sky.top);
      grad.addColorStop(0.55, sky.mid);
      grad.addColorStop(1, sky.hor);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    this._drawCelestial(ctx, w, h, timeSec);
    this._drawClouds(ctx, w, h, dt);
    this._drawTerrainSilhouette(ctx, w, h);
    this._drawLightning(ctx, w, h, dt);
    this._drawPrecipitation(ctx, w, h, dt, timeSec);
    this._drawSnowGroundAndFog(ctx, w, h, timeSec);
  }
}

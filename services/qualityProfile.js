/**
 * Device & WebGL Quality Profile Engine + Rolling FPS Monitor
 * Automatically selects optimal 3D WebGL / Shader presets for Desktop vs Android WebView / Low-end devices,
 * and supports safe user override + graceful FPS step-down.
 */

export const QUALITY_PRESETS = {
  high: {
    id: 'high',
    label: 'Yüksek (Sinematik 3D)',
    shortLabel: 'Yüksek 3D',
    maxDpr: 2.0,
    cloudSteps: 5,
    rainCount: 1600,
    snowCount: 2200,
    starCount: 1100,
    globeSegments: 64,
    streamlineCount: 72,
    enablePostProcess: true,
    enableRefraction: true,
    enableGodRays: true,
    fpsTarget: 60
  },
  balanced: {
    id: 'balanced',
    label: 'Mobil Dengeli (Android / WebView)',
    shortLabel: 'Mobil Dengeli',
    maxDpr: 1.5,
    cloudSteps: 3,
    rainCount: 750,
    snowCount: 950,
    starCount: 600,
    globeSegments: 48,
    streamlineCount: 44,
    enablePostProcess: true,
    enableRefraction: true,
    enableGodRays: true,
    fpsTarget: 50
  },
  performance: {
    id: 'performance',
    label: 'Performans (Pil & Düşük GPU)',
    shortLabel: 'Performans',
    maxDpr: 1.0,
    cloudSteps: 2,
    rainCount: 280,
    snowCount: 360,
    starCount: 280,
    globeSegments: 32,
    streamlineCount: 22,
    enablePostProcess: false,
    enableRefraction: false,
    enableGodRays: false,
    fpsTarget: 35
  }
};

export function detectDeviceContext(env = null) {
  const win = env?.window || (typeof window !== 'undefined' ? window : null);
  const nav = env?.navigator || (typeof navigator !== 'undefined' ? navigator : null);

  const width = win?.innerWidth ?? 1280;
  const dpr = win?.devicePixelRatio ?? 1;
  const ua = String(nav?.userAgent || '');
  const cores = Number(nav?.hardwareConcurrency || 4);
  const deviceMemory = Number(nav?.deviceMemory || 0);
  const hasCapacitor = Boolean(win?.Capacitor?.isNativePlatform?.() || win?.AndroidNativeBridge);
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile|wv\b/i.test(ua);
  const isSmallScreen = width > 0 && width <= 920;
  const prefersReducedMotion = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  return {
    width,
    dpr,
    cores,
    deviceMemory,
    hasCapacitor,
    isMobile: hasCapacitor || isMobileUa || isSmallScreen,
    prefersReducedMotion
  };
}

export function resolveQualityPreset(requestedMode = 'auto', reducedMotion = 'auto', env = null) {
  const ctx = detectDeviceContext(env);
  const motionOff = reducedMotion === 'on' || (reducedMotion === 'auto' && ctx.prefersReducedMotion);

  if (motionOff) {
    return {
      ...QUALITY_PRESETS.performance,
      requestedMode,
      autoReason: 'reduced-motion',
      deviceContext: ctx
    };
  }

  if (requestedMode && QUALITY_PRESETS[requestedMode]) {
    return {
      ...QUALITY_PRESETS[requestedMode],
      requestedMode,
      autoReason: 'manual',
      deviceContext: ctx
    };
  }

  // Auto detection: Android APK / Mobile -> balanced (maxDpr 1.5), very weak device -> performance, desktop -> high
  if (ctx.cores <= 2 || (ctx.deviceMemory > 0 && ctx.deviceMemory <= 2)) {
    return {
      ...QUALITY_PRESETS.performance,
      requestedMode: 'auto',
      autoReason: 'low-hardware',
      deviceContext: ctx
    };
  }

  if (ctx.isMobile) {
    return {
      ...QUALITY_PRESETS.balanced,
      requestedMode: 'auto',
      autoReason: ctx.hasCapacitor ? 'android-capacitor' : 'mobile-viewport',
      deviceContext: ctx
    };
  }

  return {
    ...QUALITY_PRESETS.high,
    requestedMode: 'auto',
    autoReason: 'desktop-cinematic',
    deviceContext: ctx
  };
}

export function probeWebGLSupport() {
  if (typeof document === 'undefined') {
    return { supported: false, reason: 'no-document' };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return { supported: false, reason: 'no-webgl-context' };
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : 'Standard WebGL';
    return {
      supported: true,
      version: gl.getParameter(gl.VERSION),
      renderer: String(renderer || 'WebGL'),
      software: /swiftshader|llvmpipe|software/i.test(String(renderer || ''))
    };
  } catch (err) {
    return { supported: false, reason: err?.message || 'webgl-probe-error' };
  }
}

export class FpsQualityGuard {
  constructor({ onStepDown = null, onCriticalFallback = null } = {}) {
    this.onStepDown = onStepDown;
    this.onCriticalFallback = onCriticalFallback;
    this.frameTimes = [];
    this.lastTick = 0;
    this.lowStreak = 0;
    this.triggeredFallback = false;
  }

  reset() {
    this.frameTimes = [];
    this.lastTick = 0;
    this.lowStreak = 0;
  }

  sample(nowMs) {
    if (!this.lastTick) {
      this.lastTick = nowMs;
      return null;
    }
    const dt = nowMs - this.lastTick;
    this.lastTick = nowMs;
    if (dt <= 0 || dt > 600) return null;

    this.frameTimes.push(dt);
    if (this.frameTimes.length < 45) return null;

    const avgDt = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    const avgFps = 1000 / Math.max(1, avgDt);
    this.frameTimes = [];

    if (avgFps < 14) {
      this.lowStreak += 1;
      if (this.lowStreak >= 3 && !this.triggeredFallback) {
        this.triggeredFallback = true;
        this.onCriticalFallback?.(avgFps);
      } else {
        this.onStepDown?.(avgFps);
      }
    } else if (avgFps < 24) {
      this.lowStreak += 1;
      if (this.lowStreak >= 2) {
        this.onStepDown?.(avgFps);
      }
    } else {
      this.lowStreak = 0;
    }
    return avgFps;
  }
}

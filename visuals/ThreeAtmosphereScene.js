/**
 * ThreeAtmosphereScene.js — Cinema-Grade 3D WebGL & Custom GLSL Atmosphere Engine
 * Features:
 * - Rayleigh/Mie spectral sky + smooth tangent-frame crepuscular sun rays (seam-free)
 * - Volumetric multi-layer FBM cumulus/cirrus clouds with sunward silver-lining & storm bases
 * - Layered panoramic alpine ridge silhouette (elevation/snowline reactive) + shimmering sea reflection
 * - GPU-shader slanted rain streaks (LineSegments) & soft bokeh crystalline snow particles
 * - True lunar phase 3D sphere, twinkling starfield, forked lightning, screen-space refraction & bloom
 */

import * as THREE from 'three';
import { AtmosphereRenderer } from './AtmosphereRenderer.js';
import { QUALITY_PRESETS, FpsQualityGuard, probeWebGLSupport } from '../services/qualityProfile.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

const SKY_VERT = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldDir = normalize(worldPos.xyz);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const SKY_FRAG = /* glsl */ `
precision highp float;

varying vec3 vWorldDir;
uniform vec3 uSunDir;
uniform float uSunAlt;
uniform float uCloudCover;
uniform float uFogDensity;
uniform float uLightning;
uniform float uGodRays;
uniform float uTime;

vec3 computeSky(vec3 dir, vec3 sunDir, float sunAlt) {
  float y = clamp(dir.y, -0.25, 1.0);
  float dayFactor = smoothstep(-0.14, 0.22, sunAlt);
  float goldenFactor = exp(-pow((sunAlt - 0.05) / 0.13, 2.0));
  float blueHour = exp(-pow((sunAlt + 0.06) / 0.10, 2.0));
  float nightFactor = 1.0 - smoothstep(-0.18, 0.04, sunAlt);

  vec3 dayZenith = vec3(0.06, 0.32, 0.74);
  vec3 dayHorizon = vec3(0.38, 0.68, 0.96);
  vec3 duskZenith = vec3(0.14, 0.18, 0.44);
  vec3 duskHorizon = vec3(0.96, 0.48, 0.24);
  vec3 nightZenith = vec3(0.028, 0.058, 0.155);
  vec3 nightHorizon = vec3(0.072, 0.158, 0.325);

  vec3 zenith = mix(nightZenith, dayZenith, dayFactor);
  zenith = mix(zenith, duskZenith, goldenFactor * 0.65);

  vec3 horizon = mix(nightHorizon, dayHorizon, dayFactor);
  horizon = mix(horizon, vec3(0.16, 0.30, 0.58), blueHour * 0.55);
  horizon = mix(horizon, duskHorizon, goldenFactor * 0.85);

  float horizonPow = pow(1.0 - max(y, 0.0), 2.55);
  vec3 col = mix(zenith, horizon, horizonPow);

  // Night atmospheric airglow emerald-cyan belt just above the horizon
  float airglowBand = exp(-pow((y - 0.07) / 0.10, 2.0)) * nightFactor * (1.0 - uCloudCover * 0.75);
  col += vec3(0.035, 0.135, 0.195) * airglowBand;

  // Overcast & fog atmospheric scatter (luminous slate-cobalt, never muddy black)
  vec3 overcastCol = mix(vec3(0.065, 0.115, 0.205), vec3(0.32, 0.42, 0.54), dayFactor);
  col = mix(col, overcastCol, clamp(uCloudCover * 0.52 + uFogDensity * 0.32, 0.0, 0.82));

  // Mie scattering solar halo + crisp disc
  vec3 dNorm = normalize(dir);
  vec3 sNorm = normalize(sunDir);
  float mu = max(dot(dNorm, sNorm), 0.0);
  float miePhase = pow(mu, 8.0) * 0.32 + pow(mu, 72.0) * 0.88;
  float sunDisc = smoothstep(0.9985, 0.9996, mu) * (1.0 - uCloudCover * 0.85);
  vec3 sunColor = mix(vec3(1.0, 0.48, 0.18), vec3(1.0, 0.95, 0.84), smoothstep(0.0, 0.36, sunAlt));
  float sunVis = smoothstep(-0.08, 0.06, sunAlt) * (1.0 - clamp(uFogDensity * 0.72, 0.0, 0.9));
  col += sunColor * (miePhase * (1.0 - uCloudCover * 0.55) + sunDisc * 2.2) * sunVis;

  // Seam-free crepuscular rays using orthonormal tangent basis around sunDir
  if (uGodRays > 0.5 && sunAlt > -0.05) {
    vec3 refAxis = abs(sNorm.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 sunRight = normalize(cross(refAxis, sNorm));
    vec3 sunUp = cross(sNorm, sunRight);
    vec2 proj = vec2(dot(dNorm, sunRight), dot(dNorm, sunUp));
    float rayNoise = 0.5 + 0.5 * sin((proj.x * 22.0 + proj.y * 14.0) + uTime * 0.18)
                   * cos((proj.x * 16.0 - proj.y * 19.0) - uTime * 0.12);
    float rayMask = pow(mu, 4.2) * smoothstep(0.92, 0.12, uCloudCover) * sunVis;
    col += sunColor * rayNoise * rayMask * 0.22;
  }

  // Soft horizon atmospheric scatter below y = 0
  float below = smoothstep(-0.18, 0.02, y);
  col = mix(horizon * 0.38, col, below);

  // Volumetric storm lightning flash
  col += vec3(0.74, 0.86, 1.0) * uLightning * (0.26 + 0.48 * horizonPow);

  // ACES tone compression
  col = col / (col + vec3(0.82));
  return pow(max(col, 0.0), vec3(0.94));
}

void main() {
  vec3 dir = normalize(vWorldDir);
  gl_FragColor = vec4(computeSky(dir, uSunDir, uSunAlt), 1.0);
}
`;

const CLOUD_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const CLOUD_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying vec3 vWorldPos;

uniform float uTime;
uniform float uCoverage;
uniform float uDensity;
uniform float uScale;
uniform float uSunAlt;
uniform float uLightning;
uniform float uLayerTint;
uniform vec2 uWindOffset;
uniform vec3 uSunDir;
uniform int uOctaves;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 6; i++) {
    if (i >= uOctaves) break;
    v += a * noise2(p);
    p = rot * p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  if (uCoverage <= 0.02) discard;

  vec2 uv = (vUv - 0.5) * uScale + uWindOffset;
  float n = fbm(uv);
  float detail = fbm(uv * 2.35 - uWindOffset * 0.4 + vec2(uTime * 0.014));
  float billow = abs(n * 2.0 - 1.0);
  float shape = mix(n, detail, 0.34) - billow * 0.14;

  float thresh = mix(0.72, 0.18, clamp(uCoverage, 0.0, 1.0));
  float alpha = smoothstep(thresh, thresh + 0.25, shape);

  float radial = length(vUv - 0.5) * 2.0;
  alpha *= (1.0 - smoothstep(0.50, 0.96, radial));
  alpha *= clamp(uDensity, 0.0, 1.0);
  if (alpha < 0.01) discard;

  float day = smoothstep(-0.12, 0.24, uSunAlt);
  float dusk = exp(-pow((uSunAlt - 0.05) / 0.13, 2.0));
  float sunAlign = max(dot(normalize(vWorldPos), normalize(uSunDir)), 0.0);

  vec3 baseDark = mix(vec3(0.04, 0.07, 0.13), vec3(0.30, 0.38, 0.50), day);
  vec3 litTop = mix(vec3(0.15, 0.22, 0.35), vec3(0.97, 0.98, 1.0), day);
  litTop = mix(litTop, vec3(1.0, 0.66, 0.42), dusk * 0.78);

  // Silver-lining translucent edge scatter toward sun
  float edgeGlow = (1.0 - smoothstep(thresh, thresh + 0.42, shape)) * pow(sunAlign, 4.0);
  float selfShade = smoothstep(0.18, 0.85, detail);
  vec3 cloudCol = mix(baseDark, litTop, selfShade * 0.78 + pow(sunAlign, 5.0) * 0.42 + edgeGlow * 0.55);
  cloudCol *= mix(0.88, 1.10, uLayerTint);

  cloudCol += vec3(0.75, 0.88, 1.0) * uLightning * (0.35 + 0.85 * (1.0 - selfShade));
  gl_FragColor = vec4(cloudCol, alpha);
}
`;

// Panoramic Layered Mountain Ridge + Atmospheric Water Reflection Plane
const VISTA_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

const VISTA_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform float uTime;
uniform float uSunAlt;
uniform float uSunScreenX;
uniform float uCloudCover;
uniform float uFogDensity;
uniform float uLightning;
uniform float uSnowMix;
uniform float uElevFactor;
uniform vec2 uWindOffset;
uniform float uYawOffset;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float noise1(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}

float ridge(float x, float freq) {
  float a = 0.55 * noise1(x * freq);
  a += 0.28 * noise1(x * freq * 2.17 + 4.3);
  a += 0.14 * abs(noise1(x * freq * 4.41 + 9.1) * 2.0 - 1.0);
  return a;
}

void main() {
  float x = vUv.x + uYawOffset * 0.35;
  float y = vUv.y;

  float horizonY = 0.265;
  if (y > 0.48) discard;

  float day = smoothstep(-0.14, 0.22, uSunAlt);
  float dusk = exp(-pow((uSunAlt - 0.05) / 0.13, 2.0));
  float night = 1.0 - smoothstep(-0.16, 0.03, uSunAlt);

  vec3 mistCol = mix(vec3(0.03, 0.06, 0.14), vec3(0.32, 0.52, 0.78), day);
  mistCol = mix(mistCol, vec3(0.75, 0.40, 0.28), dusk * 0.70);
  mistCol = mix(mistCol, mistCol * 0.55 + vec3(0.14, 0.19, 0.26), clamp(uCloudCover * 0.6, 0.0, 0.8));
  mistCol += vec3(0.55, 0.72, 0.95) * uLightning * 0.35;

  float ampBoost = mix(0.045, 0.115, uElevFactor);

  // Far, mid, and foreground mountain silhouettes
  float hFar  = horizonY + (ridge(x + 1.2, 5.2) - 0.22) * ampBoost * 1.15;
  float hMid  = horizonY + (ridge(x + 6.7, 7.6) - 0.32) * ampBoost * 0.85;
  float hNear = horizonY - 0.015 + (ridge(x + 12.1, 11.4) - 0.42) * ampBoost * 0.58;

  vec3 mountainFar  = mix(vec3(0.055, 0.105, 0.215), vec3(0.24, 0.38, 0.56), day);
  vec3 mountainMid  = mix(vec3(0.036, 0.068, 0.150), vec3(0.14, 0.24, 0.39), day);
  vec3 mountainNear = mix(vec3(0.020, 0.038, 0.088), vec3(0.08, 0.14, 0.24), day);

  mountainFar  = mix(mountainFar,  vec3(0.52, 0.34, 0.38), dusk * 0.42);
  mountainMid  = mix(mountainMid,  vec3(0.32, 0.22, 0.30), dusk * 0.35);

  vec4 outCol = vec4(0.0);

  if (y < hFar && y >= horizonY - 0.025) {
    float snowMask = smoothstep(horizonY + ampBoost * 0.45, horizonY + ampBoost * 0.85, y) * uSnowMix;
    vec3 snowCol = mix(vec3(0.35, 0.46, 0.62), vec3(0.86, 0.92, 0.98), day);
    vec3 col = mix(mountainFar, snowCol, snowMask * 0.72);
    col = mix(col, mistCol, 0.40 + uFogDensity * 0.40);
    float ridgeRim = exp(-abs(y - hFar) * 230.0) * (dusk * 0.50 + day * 0.14 + night * 0.08 + uLightning * 0.55);
    col += mix(vec3(0.35, 0.65, 0.95), vec3(1.0, 0.72, 0.48), clamp(dusk + day * 0.5, 0.0, 1.0)) * ridgeRim;
    outCol = vec4(col, 0.95);
  }
  if (y < hMid && y >= horizonY - 0.035) {
    float snowMask = smoothstep(horizonY + ampBoost * 0.35, horizonY + ampBoost * 0.72, y) * uSnowMix;
    vec3 snowCol = mix(vec3(0.26, 0.36, 0.52), vec3(0.82, 0.89, 0.96), day);
    vec3 col = mix(mountainMid, snowCol, snowMask * 0.65);
    col = mix(col, mistCol, 0.22 + uFogDensity * 0.45);
    outCol = vec4(col, 0.97);
  }
  if (y < hNear) {
    float waterMask = 1.0 - smoothstep(horizonY - 0.075, horizonY - 0.02, y);
    vec3 col = mix(mountainNear, mistCol * 0.48, waterMask * 0.55);

    if (y < horizonY - 0.035) {
      float depth = clamp((horizonY - 0.035 - y) / 0.22, 0.0, 1.0);
      float ripple = sin(vUv.x * 160.0 + uTime * 1.4 + noise1(y * 120.0) * 6.0)
                   * cos(y * 280.0 - uTime * 2.1);
      float glitterBand = exp(-pow((vUv.x - uSunScreenX) / mix(0.05, 0.18, depth), 2.0));
      float glitter = smoothstep(0.55, 0.95, ripple) * glitterBand * (day * 0.65 + dusk * 0.95 + night * 0.38) * (1.0 - uCloudCover * 0.82);
      vec3 waterBase = mix(vec3(0.015, 0.034, 0.082), vec3(0.08, 0.20, 0.36), day * (1.0 - depth * 0.55));
      waterBase = mix(waterBase, mistCol * 0.65, exp(-depth * 4.5) * 0.68);
      vec3 specCol = mix(vec3(0.65, 0.82, 1.0), vec3(1.0, 0.72, 0.40), dusk);
      col = waterBase + specCol * glitter * 0.42;
      col += vec3(0.55, 0.75, 1.0) * uLightning * 0.28 * (1.0 - depth * 0.5);
    } else if (night > 0.15) {
      // Soft radial harbor bokeh glow along dark shoreline (zero square pixel dots)
      float gridX = x * 46.0;
      float cell = floor(gridX);
      float f = fract(gridX) - 0.5;
      float h = hash11(cell * 13.7 + 2.1);
      if (h > 0.84) {
        float ly = horizonY - 0.024 - (fract(h * 19.3) - 0.5) * 0.010;
        float dist = length(vec2(f * 1.4, (y - ly) * 95.0));
        float glow = exp(-dist * dist * 5.2) * (0.28 + 0.16 * sin(uTime * 1.6 + cell));
        col += vec3(1.0, 0.76, 0.42) * night * glow;
      }
    }
    outCol = vec4(col, 0.98);
  }

  // Soft horizon atmospheric haze blending seamlessly into 3D sky
  float topFeather = smoothstep(0.42, 0.25, y);
  if (outCol.a <= 0.01) {
    float hazeLine = exp(-pow((y - horizonY) / 0.07, 2.0)) * (0.28 + uFogDensity * 0.45);
    gl_FragColor = vec4(mistCol, hazeLine * topFeather);
  } else {
    gl_FragColor = vec4(outCol.rgb, outCol.a);
  }
}
`;

const MOON_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vLocalPos;
void main() {
  vLocalPos = normalize(position);
  vNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const MOON_FRAG = /* glsl */ `
precision highp float;
varying vec3 vNormal;
varying vec3 vLocalPos;
uniform float uPhaseFrac;
uniform float uOpacity;

float hash3(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float craterNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x),
        mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
        mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}

void main() {
  float theta = (1.0 - uPhaseFrac) * 6.2831853;
  vec3 lightDir = normalize(vec3(sin(theta), 0.16, cos(theta)));
  float n1 = craterNoise(vLocalPos * 4.5);
  float n2 = craterNoise(vLocalPos * 14.0);
  float maria = smoothstep(0.35, 0.72, n1);
  vec3 bumpedNormal = normalize(vLocalPos + vec3(n2 - 0.5) * 0.16);
  float diff = smoothstep(-0.08, 0.22, dot(bumpedNormal, lightDir));
  vec3 albedo = mix(vec3(0.55, 0.58, 0.64), vec3(0.92, 0.94, 0.97), maria);
  vec3 col = albedo * (0.06 + 0.98 * diff);
  gl_FragColor = vec4(col, uOpacity);
}
`;

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute float aPhase;
varying float vTwinkle;
uniform float uTime;
void main() {
  vTwinkle = 0.55 + 0.45 * sin(uTime * 1.9 + aPhase);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (160.0 / max(-mv.z, 1.0));
  gl_Position = projectionMatrix * mv;
}
`;

const STAR_FRAG = /* glsl */ `
precision mediump float;
varying float vTwinkle;
uniform float uOpacity;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c);
  if (r > 0.5) discard;
  float glow = pow(1.0 - r * 2.0, 2.3);
  gl_FragColor = vec4(vec3(0.92, 0.96, 1.0), glow * vTwinkle * uOpacity);
}
`;

// Tapered Rain Streak Shader (LineSegments — zero square points)
const RAIN_VERT = /* glsl */ `
attribute float aEnd;
attribute float aSeed;
varying float vEnd;
varying float vDepth;
varying float vSeed;
void main() {
  vEnd = aEnd;
  vSeed = aSeed;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDepth = clamp(1.0 - (-mv.z - 2.0) / 26.0, 0.15, 1.0);
  gl_Position = projectionMatrix * mv;
}
`;

const RAIN_FRAG = /* glsl */ `
precision mediump float;
varying float vEnd;
varying float vDepth;
varying float vSeed;
uniform float uOpacity;
uniform float uLightning;
void main() {
  float streakGrad = smoothstep(0.0, 0.85, vEnd) * 0.78 + 0.12;
  vec3 tint = mix(vec3(0.62, 0.82, 0.98), vec3(0.92, 0.97, 1.0), vEnd);
  tint += vec3(0.4, 0.5, 0.7) * uLightning;
  float alpha = uOpacity * streakGrad * vDepth * (0.55 + 0.45 * vSeed);
  gl_FragColor = vec4(tint, alpha);
}
`;

// Soft Bokeh & Hexagonal Crystal Snow Shader
const SNOW_VERT = /* glsl */ `
attribute float aSize;
attribute float aSeed;
varying float vSeed;
varying float vDepth;
void main() {
  vSeed = aSeed;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = max(-mv.z, 1.0);
  vDepth = clamp(1.0 - (dist - 1.5) / 28.0, 0.25, 1.0);
  gl_PointSize = clamp(aSize * (150.0 / dist), 3.0, 22.0);
  gl_Position = projectionMatrix * mv;
}
`;

const SNOW_FRAG = /* glsl */ `
precision mediump float;
varying float vSeed;
varying float vDepth;
uniform float uOpacity;
uniform float uTime;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c);
  if (r > 0.5) discard;
  float soft = smoothstep(0.5, 0.06, r);
  float angle = atan(c.y, c.x) + vSeed * 6.28 + uTime * 0.6;
  float crystal = 0.82 + 0.18 * cos(angle * 6.0);
  float glow = pow(soft, 1.65) * crystal;
  gl_FragColor = vec4(vec3(0.94, 0.97, 1.0), glow * uOpacity * vDepth * (0.65 + 0.35 * sin(uTime * 2.2 + vSeed * 12.0)));
}
`;

const POST_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const POST_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform vec2 uResolution;
uniform float uTime;
uniform float uRainGlass;
uniform float uBloomStrength;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 rainRefractOffset(vec2 uv, float t, float amount) {
  if (amount <= 0.01) return vec2(0.0);
  vec2 aspect = vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
  vec2 st = uv * aspect * vec2(15.0, 8.5);
  st.y += t * 0.45;

  vec2 id = floor(st);
  vec2 gv = fract(st) - 0.5;
  float n = hash21(id);
  float dropActive = step(0.66, n);

  float yShift = sin(t * (1.2 + n) + n * 6.28) * 0.18;
  vec2 dropPos = vec2((n - 0.5) * 0.5, yShift);
  vec2 d = gv - dropPos;
  float dist = length(d * vec2(1.0, 0.70));
  float droplet = smoothstep(0.22, 0.02, dist) * dropActive;

  return -d * droplet * 0.024 * amount;
}

void main() {
  vec2 refractUv = vUv + rainRefractOffset(vUv, uTime, uRainGlass);
  refractUv = clamp(refractUv, vec2(0.001), vec2(0.999));

  vec3 base = texture2D(tDiffuse, refractUv).rgb;

  if (uBloomStrength > 0.01) {
    vec2 px = 2.5 / max(uResolution, vec2(1.0));
    vec3 blur = (
      texture2D(tDiffuse, clamp(refractUv + vec2(px.x, 0.0), 0.0, 1.0)).rgb +
      texture2D(tDiffuse, clamp(refractUv - vec2(px.x, 0.0), 0.0, 1.0)).rgb +
      texture2D(tDiffuse, clamp(refractUv + vec2(0.0, px.y), 0.0, 1.0)).rgb +
      texture2D(tDiffuse, clamp(refractUv - vec2(0.0, px.y), 0.0, 1.0)).rgb
    ) * 0.25;
    vec3 bright = max(blur - vec3(0.55), vec3(0.0));
    base += bright * uBloomStrength;
  }

  if (uRainGlass > 0.05) {
    float sheen = length(refractUv - vUv) * 26.0;
    base += vec3(0.58, 0.80, 1.0) * min(sheen, 0.16) * uRainGlass;
  }

  gl_FragColor = vec4(base, 1.0);
}
`;

export class ThreeAtmosphereScene {
  constructor(canvas2d, webglCanvas, options = {}) {
    this.canvas2d = canvas2d;
    this.webglCanvas = webglCanvas;
    this.onQualityChange = options.onQualityChange || null;
    this.onDegraded = options.onDegraded || null;

    this.quality = options.qualityPreset || QUALITY_PRESETS.high;
    this.reducedMotionMode = options.reducedMotion || 'auto';
    this.paused = false;
    this.viewportLocked = false;
    this.running = false;
    this.rafId = null;
    this.isDegraded = false;
    this.fallback2d = null;

    this.pointer = { x: 0, y: 0 };
    this.cameraPreset = 'overview';
    this.cameraLerp = { pitch: 0.10, yaw: 0, fov: 62 };
    this.lightningFlash = 0;
    this.lightningTimer = 0;
    this.windAdvect = { x: 0, y: 0 };
    this.lastTime = 0;

    this.state = {
      sunAltDeg: 22,
      sunAzDeg: 185,
      moonAltDeg: -10,
      phaseFrac: 0.45,
      cloudLow: 25,
      cloudMid: 30,
      cloudHigh: 40,
      windKmh: 16,
      windDirDeg: 240,
      precipMm: 0,
      snowFraction: 0,
      crystalType: '',
      netSnowDepthCm: 0,
      visibilityM: 12000,
      cape: 120,
      tempC: 12,
      elevationM: 40,
      inversion: false
    };

    this.fpsGuard = new FpsQualityGuard({
      onStepDown: () => this.stepDownQuality(),
      onCriticalFallback: (fps) => this.degradeTo2D(`Düşük FPS (${Math.round(fps)} FPS)`)
    });

    this.initThreeOrFallback();
    this.bindEvents();
  }

  initThreeOrFallback() {
    if (!this.webglCanvas) {
      this.degradeTo2D('WebGL canvas eksik');
      return;
    }
    const probe = probeWebGLSupport();
    if (!probe.supported) {
      this.degradeTo2D(probe.reason);
      return;
    }

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.webglCanvas,
        antialias: false,
        alpha: false,
        powerPreference: this.quality.id === 'high' ? 'high-performance' : 'default',
        stencil: false,
        depth: true
      });
      this.renderer.setClearColor(0x040710, 1);

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(0x0b1526, 0.004);

      this.camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 400);
      this.camera.position.set(0, 1.8, 0);

      this.buildSkyDome();
      this.buildStarsAndMoon();
      this.buildClouds();
      this.buildHorizonVista();
      this.buildWeatherParticles();
      this.buildLightningBolt();
      this.buildPostPipeline();

      this.resize();
      this.webglCanvas.style.opacity = '1';
      if (this.canvas2d) {
        this.canvas2d.style.opacity = '0';
        this.canvas2d.style.pointerEvents = 'none';
      }
      const cssSky = document.getElementById('sky-css-fallback');
      if (cssSky) cssSky.style.opacity = '0.12';
    } catch (err) {
      console.warn('[ThreeAtmosphereScene] Init error -> 2D fallback:', err);
      this.degradeTo2D(err?.message || 'three-init-failed');
    }
  }

  buildSkyDome() {
    const geo = new THREE.SphereGeometry(180, 32, 20);
    this.skyUniforms = {
      uSunDir: { value: new THREE.Vector3(0.3, 0.5, -0.8).normalize() },
      uSunAlt: { value: 0.35 },
      uCloudCover: { value: 0.3 },
      uFogDensity: { value: 0.05 },
      uLightning: { value: 0.0 },
      uGodRays: { value: this.quality.enableGodRays ? 1.0 : 0.0 },
      uTime: { value: 0 }
    };
    this.skyMesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: this.skyUniforms,
        side: THREE.BackSide,
        depthWrite: false
      })
    );
    this.scene.add(this.skyMesh);
  }

  buildHorizonVista() {
    this.vistaUniforms = {
      uTime: { value: 0 },
      uSunAlt: { value: 0.35 },
      uSunScreenX: { value: 0.55 },
      uCloudCover: { value: 0.3 },
      uFogDensity: { value: 0.05 },
      uLightning: { value: 0 },
      uSnowMix: { value: 0 },
      uElevFactor: { value: 0.1 },
      uWindOffset: { value: new THREE.Vector2(0, 0) },
      uYawOffset: { value: 0 }
    };
    const vistaMat = new THREE.ShaderMaterial({
      vertexShader: VISTA_VERT,
      fragmentShader: VISTA_FRAG,
      uniforms: this.vistaUniforms,
      transparent: true,
      depthWrite: false,
      depthTest: false
    });
    this.vistaQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), vistaMat);
    this.vistaQuad.frustumCulled = false;
    this.vistaQuad.renderOrder = 2;
    this.scene.add(this.vistaQuad);
  }

  buildStarsAndMoon() {
    const maxStars = QUALITY_PRESETS.high.starCount;
    const positions = new Float32Array(maxStars * 3);
    const sizes = new Float32Array(maxStars);
    const phases = new Float32Array(maxStars);

    for (let i = 0; i < maxStars; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(clamp(0.06 + v * 0.94, -1, 1));
      const r = 140;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      sizes[i] = 0.85 + Math.random() * 2.3;
      phases[i] = Math.random() * Math.PI * 2;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    starGeo.setDrawRange(0, this.quality.starCount);

    this.starUniforms = { uTime: { value: 0 }, uOpacity: { value: 0 } };
    this.starField = new THREE.Points(
      starGeo,
      new THREE.ShaderMaterial({
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        uniforms: this.starUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.scene.add(this.starField);

    this.moonUniforms = { uPhaseFrac: { value: 0.45 }, uOpacity: { value: 0 } };
    this.moonMesh = new THREE.Mesh(
      new THREE.SphereGeometry(4.4, 24, 24),
      new THREE.ShaderMaterial({
        vertexShader: MOON_VERT,
        fragmentShader: MOON_FRAG,
        uniforms: this.moonUniforms,
        transparent: true,
        depthWrite: false
      })
    );
    this.scene.add(this.moonMesh);
  }

  buildClouds() {
    this.cloudLayers = [];
    const configs = [
      { y: 26, size: 175, scale: 3.1, tint: 1.0, speedMul: 0.45 },
      { y: 18, size: 160, scale: 2.6, tint: 0.78, speedMul: 0.75 },
      { y: 11.5, size: 150, scale: 2.2, tint: 0.50, speedMul: 1.15 }
    ];

    configs.forEach((cfg) => {
      const uniforms = {
        uTime: { value: 0 },
        uCoverage: { value: 0.3 },
        uDensity: { value: 0.65 },
        uScale: { value: cfg.scale },
        uSunAlt: { value: 0.35 },
        uLightning: { value: 0 },
        uLayerTint: { value: cfg.tint },
        uWindOffset: { value: new THREE.Vector2(0, 0) },
        uSunDir: { value: new THREE.Vector3(0.3, 0.5, -0.8).normalize() },
        uOctaves: { value: Math.max(2, this.quality.cloudSteps || 4) }
      };
      const geo = new THREE.PlaneGeometry(cfg.size, cfg.size, 8, 8);
      geo.rotateX(Math.PI / 2);
      const mesh = new THREE.Mesh(
        geo,
        new THREE.ShaderMaterial({
          vertexShader: CLOUD_VERT,
          fragmentShader: CLOUD_FRAG,
          uniforms,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide
        })
      );
      mesh.position.set(0, cfg.y, -18);
      mesh.rotation.x = 0.08;
      this.scene.add(mesh);
      this.cloudLayers.push({ mesh, uniforms, speedMul: cfg.speedMul });
    });
  }

  buildWeatherParticles() {
    // Realistic Slanted Streak Rain (LineSegments — zero pixelated squares)
    const maxRain = QUALITY_PRESETS.high.rainCount;
    const rainPos = new Float32Array(maxRain * 2 * 3);
    const rainEnds = new Float32Array(maxRain * 2);
    const rainSeeds = new Float32Array(maxRain * 2);
    this.rainHeads = new Float32Array(maxRain * 3);
    this.rainLengths = new Float32Array(maxRain);

    for (let i = 0; i < maxRain; i++) {
      const x = (Math.random() - 0.5) * 34;
      const y = Math.random() * 22;
      const z = -2 - Math.random() * 26;
      const len = 0.42 + Math.random() * 0.55;
      const seed = Math.random();

      this.rainHeads[i * 3] = x;
      this.rainHeads[i * 3 + 1] = y;
      this.rainHeads[i * 3 + 2] = z;
      this.rainLengths[i] = len;

      rainPos[i * 6] = x;
      rainPos[i * 6 + 1] = y;
      rainPos[i * 6 + 2] = z;
      rainPos[i * 6 + 3] = x;
      rainPos[i * 6 + 4] = y + len;
      rainPos[i * 6 + 5] = z;

      rainEnds[i * 2] = 1.0;
      rainEnds[i * 2 + 1] = 0.0;
      rainSeeds[i * 2] = seed;
      rainSeeds[i * 2 + 1] = seed;
    }

    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
    rainGeo.setAttribute('aEnd', new THREE.BufferAttribute(rainEnds, 1));
    rainGeo.setAttribute('aSeed', new THREE.BufferAttribute(rainSeeds, 1));
    rainGeo.setDrawRange(0, this.quality.rainCount * 2);

    this.rainUniforms = { uOpacity: { value: 0 }, uLightning: { value: 0 } };
    this.rainLines = new THREE.LineSegments(
      rainGeo,
      new THREE.ShaderMaterial({
        vertexShader: RAIN_VERT,
        fragmentShader: RAIN_FRAG,
        uniforms: this.rainUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.rainLines.renderOrder = 4;
    this.scene.add(this.rainLines);

    // Soft Bokeh / Crystal Snow Particles (custom radial GLSL shader)
    const maxSnow = QUALITY_PRESETS.high.snowCount;
    const snowPos = new Float32Array(maxSnow * 3);
    const snowSeed = new Float32Array(maxSnow);
    const snowSize = new Float32Array(maxSnow);
    for (let i = 0; i < maxSnow; i++) {
      snowPos[i * 3] = (Math.random() - 0.5) * 36;
      snowPos[i * 3 + 1] = Math.random() * 22;
      snowPos[i * 3 + 2] = -1.5 - Math.random() * 28;
      snowSeed[i] = Math.random();
      snowSize[i] = 0.75 + Math.random() * 1.45;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
    snowGeo.setAttribute('aSeed', new THREE.BufferAttribute(snowSeed, 1));
    snowGeo.setAttribute('aSize', new THREE.BufferAttribute(snowSize, 1));
    snowGeo.setDrawRange(0, this.quality.snowCount);
    this.snowSeeds = snowSeed;

    this.snowUniforms = { uOpacity: { value: 0 }, uTime: { value: 0 } };
    this.snowPoints = new THREE.Points(
      snowGeo,
      new THREE.ShaderMaterial({
        vertexShader: SNOW_VERT,
        fragmentShader: SNOW_FRAG,
        uniforms: this.snowUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.snowPoints.renderOrder = 4;
    this.scene.add(this.snowPoints);
  }

  buildLightningBolt() {
    const pts = [];
    for (let i = 0; i < 10; i++) pts.push(new THREE.Vector3(0, 14 - i * 1.4, -28));
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    this.lightningMat = new THREE.LineBasicMaterial({ color: 0xdbeafe, transparent: true, opacity: 0 });
    this.lightningLine = new THREE.Line(geo, this.lightningMat);
    this.scene.add(this.lightningLine);
  }

  buildPostPipeline() {
    this.renderTarget = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat
    });
    this.postScene = new THREE.Scene();
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postUniforms = {
      tDiffuse: { value: this.renderTarget.texture },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uTime: { value: 0 },
      uRainGlass: { value: 0 },
      uBloomStrength: { value: 0.30 }
    };
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: POST_VERT,
        fragmentShader: POST_FRAG,
        uniforms: this.postUniforms,
        depthWrite: false,
        depthTest: false
      })
    );
    this.postScene.add(quad);
  }

  bindEvents() {
    this._onResize = () => this.resize();
    this._onPointerMove = (e) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      this.pointer.x = (e.clientX / w - 0.5) * 2;
      this.pointer.y = (e.clientY / h - 0.5) * 2;
    };
    this._onVisibility = () => {
      if (document.hidden) {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      } else if (this.running && !this.paused && !this.viewportLocked && !this.isDegraded) {
        this.lastTime = performance.now();
        this.fpsGuard.reset();
        this.loop(this.lastTime);
      }
    };
    this._onContextLost = (e) => {
      e.preventDefault();
      this.degradeTo2D('webglcontextlost');
    };

    window.addEventListener('resize', this._onResize, { passive: true });
    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    document.addEventListener('visibilitychange', this._onVisibility);
    if (this.webglCanvas) {
      this.webglCanvas.addEventListener('webglcontextlost', this._onContextLost);
    }
  }

  stepDownQuality() {
    if (this.isDegraded) return;
    if (this.quality.id === 'high') {
      this.setQualityPreset(QUALITY_PRESETS.balanced, 'fps-auto-stepdown');
    } else if (this.quality.id === 'balanced') {
      this.setQualityPreset(QUALITY_PRESETS.performance, 'fps-auto-stepdown');
    }
  }

  degradeTo2D(reason = 'fallback') {
    if (this.isDegraded) return;
    this.isDegraded = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    try {
      this.renderer?.dispose();
    } catch {
      // ignore
    }
    if (this.webglCanvas) this.webglCanvas.style.opacity = '0';
    if (this.canvas2d) this.canvas2d.style.opacity = '1';
    const cssSky = document.getElementById('sky-css-fallback');
    if (cssSky) cssSky.style.opacity = '1';

    if (this.canvas2d && !this.fallback2d) {
      this.fallback2d = new AtmosphereRenderer(this.canvas2d, null);
      this.fallback2d.setReducedMotion(this.reducedMotionMode);
      this.fallback2d.updateState(this.state);
      this.fallback2d.setPaused(this.paused);
      this.fallback2d.setViewportLock(this.viewportLocked);
      if (this.running) this.fallback2d.start();
    }
    this.onDegraded?.(reason);
  }

  setQualityPreset(preset, reason = 'manual') {
    if (!preset) return;
    this.quality = preset;
    if (this.isDegraded || !this.renderer) return;

    this.resize();
    if (this.skyUniforms) this.skyUniforms.uGodRays.value = preset.enableGodRays ? 1.0 : 0.0;
    if (this.starField) this.starField.geometry.setDrawRange(0, preset.starCount);
    if (this.rainLines) this.rainLines.geometry.setDrawRange(0, preset.rainCount * 2);
    if (this.snowPoints) this.snowPoints.geometry.setDrawRange(0, preset.snowCount);
    this.cloudLayers?.forEach((layer) => {
      layer.uniforms.uOctaves.value = Math.max(2, preset.cloudSteps || 3);
    });
    this.fpsGuard.reset();
    this.onQualityChange?.(preset, reason);
  }

  setCameraPreset(tabName) {
    this.cameraPreset = tabName || 'overview';
  }

  updateState(nextState = {}) {
    Object.assign(this.state, nextState);
    this.syncCssSkyFallback();
    if (this.fallback2d) {
      this.fallback2d.updateState(this.state);
    }
  }

  syncCssSkyFallback() {
    const cssSky = document.getElementById('sky-css-fallback');
    if (!cssSky) return;
    const alt = Number(this.state.sunAltDeg ?? 20);
    const storm = Number(this.state.precipMm ?? 0) > 1.2 || Number(this.state.cape ?? 0) > 900;
    let bg = 'linear-gradient(180deg, #060b16 0%, #0d1b32 52%, #132844 100%)';
    if (alt >= 16) {
      bg = storm
        ? 'linear-gradient(180deg, #0f172a 0%, #1e293b 55%, #334155 100%)'
        : 'linear-gradient(180deg, #0b264d 0%, #15457a 52%, #246094 100%)';
    } else if (alt >= -4) {
      bg = 'linear-gradient(180deg, #131c3c 0%, #4b2d56 48%, #a6542d 100%)';
    }
    cssSky.style.background = bg;
  }

  resize() {
    if (this.fallback2d) this.fallback2d.resize();
    if (this.isDegraded || !this.renderer || !this.webglCanvas) return;

    const w = Math.max(320, window.innerWidth || 1280);
    const h = Math.max(240, window.innerHeight || 720);
    const rawDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(rawDpr, this.quality.maxDpr || 1.5);

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    if (this.renderTarget) {
      this.renderTarget.setSize(Math.max(2, Math.floor(w * dpr)), Math.max(2, Math.floor(h * dpr)));
    }
    if (this.postUniforms) {
      this.postUniforms.uResolution.value.set(w * dpr, h * dpr);
    }
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.fallback2d) this.fallback2d.setPaused(this.paused);
    if (!this.paused && this.running && !this.viewportLocked && !this.isDegraded && !this.rafId && !document.hidden) {
      this.lastTime = performance.now();
      this.loop(this.lastTime);
    }
  }

  setReducedMotion(mode) {
    this.reducedMotionMode = mode || 'auto';
    if (this.fallback2d) this.fallback2d.setReducedMotion(this.reducedMotionMode);
  }

  setViewportLock(locked) {
    this.viewportLocked = Boolean(locked);
    if (this.fallback2d) this.fallback2d.setViewportLock(this.viewportLocked);
    if (!this.viewportLocked && this.running && !this.paused && !this.isDegraded && !this.rafId && !document.hidden) {
      this.lastTime = performance.now();
      this.loop(this.lastTime);
    }
  }

  start() {
    this.running = true;
    if (this.fallback2d) {
      this.fallback2d.start();
      return;
    }
    if (!this.isDegraded && !this.rafId && !this.paused && !this.viewportLocked && !document.hidden) {
      this.lastTime = performance.now();
      this.loop(this.lastTime);
    }
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.fallback2d) this.fallback2d.stop();
  }

  triggerLightningShape() {
    if (!this.lightningLine) return;
    const xBase = (Math.random() - 0.5) * 44;
    const zBase = -32 - Math.random() * 20;
    const posAttr = this.lightningLine.geometry.attributes.position;
    let x = xBase;
    for (let i = 0; i < posAttr.count; i++) {
      x += (Math.random() - 0.5) * 3.4;
      posAttr.setXYZ(i, x, 16 - i * 1.75, zBase);
    }
    posAttr.needsUpdate = true;
    this.lightningFlash = 1.0;
  }

  loop(now) {
    this.rafId = null;
    if (!this.running || this.paused || this.viewportLocked || this.isDegraded || document.hidden) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - (this.lastTime || now)) / 1000));
    this.lastTime = now;
    const elapsed = now * 0.001;

    this.fpsGuard.sample(now);
    this.updateScene(dt, elapsed);
    this.renderFrame();

    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  updateScene(dt, elapsed) {
    const s = this.state;
    const sunAltRad = (Number(s.sunAltDeg || 0) * Math.PI) / 180;
    const sunAzRad = ((Number(s.sunAzDeg || 180) - 180) * Math.PI) / 180;
    const sunDir = new THREE.Vector3(
      Math.cos(sunAltRad) * Math.sin(sunAzRad),
      Math.sin(sunAltRad),
      -Math.cos(sunAltRad) * Math.cos(sunAzRad)
    ).normalize();

    const cloudTotal = clamp(
      (Number(s.cloudHigh || 0) * 0.35 + Number(s.cloudMid || 0) * 0.45 + Number(s.cloudLow || 0) * 0.55) / 100,
      0,
      1
    );
    const fogFactor = clamp(1 - Math.min(Number(s.visibilityM || 15000), 15000) / 15000, 0, 1);

    const targetCam = {
      overview: { pitch: 0.11, yaw: 0.0, fov: 62 },
      radar: { pitch: 0.22, yaw: -0.14, fov: 66 },
      atmosphere: { pitch: 0.38, yaw: 0.12, fov: 68 },
      route: { pitch: 0.08, yaw: 0.16, fov: 60 }
    }[this.cameraPreset] || { pitch: 0.11, yaw: 0, fov: 62 };

    const motionScale = this.reducedMotionMode === 'on' ? 0.2 : 1.0;
    const lerpRate = Math.min(1, dt * 3.5);
    this.cameraLerp.pitch = lerp(this.cameraLerp.pitch, targetCam.pitch - this.pointer.y * 0.03 * motionScale, lerpRate);
    this.cameraLerp.yaw = lerp(this.cameraLerp.yaw, targetCam.yaw - this.pointer.x * 0.05 * motionScale, lerpRate);
    this.cameraLerp.fov = lerp(this.cameraLerp.fov, targetCam.fov, lerpRate);

    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.x = this.cameraLerp.pitch;
    this.camera.rotation.y = this.cameraLerp.yaw;
    if (Math.abs(this.camera.fov - this.cameraLerp.fov) > 0.05) {
      this.camera.fov = this.cameraLerp.fov;
      this.camera.updateProjectionMatrix();
    }

    const stormActive = (Number(s.cape || 0) > 850 && Number(s.precipMm || 0) > 0.35) || Number(s.precipMm || 0) > 4.5;
    if (stormActive) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.triggerLightningShape();
        this.lightningTimer = 2.6 + Math.random() * 5.2;
      }
    }
    this.lightningFlash = Math.max(0, this.lightningFlash - dt * 3.6);
    this.lightningMat.opacity = this.lightningFlash * 0.95;

    this.skyUniforms.uSunDir.value.copy(sunDir);
    this.skyUniforms.uSunAlt.value = sunAltRad;
    this.skyUniforms.uCloudCover.value = cloudTotal;
    this.skyUniforms.uFogDensity.value = fogFactor;
    this.skyUniforms.uLightning.value = this.lightningFlash;
    this.skyUniforms.uTime.value = elapsed;

    if (this.vistaUniforms) {
      this.vistaUniforms.uTime.value = elapsed;
      this.vistaUniforms.uSunAlt.value = sunAltRad;
      this.vistaUniforms.uSunScreenX.value = clamp(0.5 + sunDir.x * 0.45, 0.05, 0.95);
      this.vistaUniforms.uCloudCover.value = cloudTotal;
      this.vistaUniforms.uFogDensity.value = fogFactor;
      this.vistaUniforms.uLightning.value = this.lightningFlash;
      const snowPresence = clamp(Number(s.snowFraction || 0) + clamp((4 - Number(s.tempC ?? 10)) / 8, 0, 1) * 0.65, 0, 1);
      this.vistaUniforms.uSnowMix.value = snowPresence;
      this.vistaUniforms.uElevFactor.value = clamp(Number(s.elevationM || 40) / 2200, 0.12, 1.0);
      this.vistaUniforms.uYawOffset.value = this.cameraLerp.yaw;
    }

    const dayBlend = clamp((Number(s.sunAltDeg || 0) + 10) / 30, 0, 1);
    this.scene.fog.color.setRGB(lerp(0.025, 0.22, dayBlend), lerp(0.045, 0.36, dayBlend), lerp(0.095, 0.52, dayBlend));
    this.scene.fog.density = 0.002 + fogFactor * 0.016 + (s.inversion ? 0.005 : 0);

    const nightVis = clamp((-Number(s.sunAltDeg || 0) + 4) / 14, 0, 1) * (1 - cloudTotal * 0.85);
    this.starUniforms.uTime.value = elapsed;
    this.starUniforms.uOpacity.value = nightVis;

    const moonAltRad = (Number(s.moonAltDeg ?? -20) * Math.PI) / 180;
    const moonVisible = moonAltRad > -0.15 ? clamp((moonAltRad + 0.15) * 4, 0, 1) : 0;
    const moonAzRad = sunAzRad + 2.4;
    this.moonMesh.position.set(
      95 * Math.cos(moonAltRad) * Math.sin(moonAzRad),
      95 * Math.sin(moonAltRad),
      -95 * Math.cos(moonAltRad) * Math.cos(moonAzRad)
    );
    this.moonUniforms.uPhaseFrac.value = clamp(Number(s.phaseFrac ?? 0.5), 0, 1);
    this.moonUniforms.uOpacity.value = moonVisible * (1 - cloudTotal * 0.72) * lerp(0.35, 1.0, nightVis);
    this.moonMesh.lookAt(this.camera.position);

    const windRad = ((Number(s.windDirDeg || 240) - 180) * Math.PI) / 180;
    const windScale = clamp(Number(s.windKmh || 10) / 80, 0.03, 1.4) * motionScale;
    this.windAdvect.x += Math.sin(windRad) * windScale * dt * 0.09;
    this.windAdvect.y += Math.cos(windRad) * windScale * dt * 0.09;

    const coverages = [
      clamp(Number(s.cloudHigh || 0) / 100, 0, 1),
      clamp(Number(s.cloudMid || 0) / 100, 0, 1),
      clamp(Number(s.cloudLow || 0) / 100, 0, 1)
    ];
    this.cloudLayers.forEach((layer, i) => {
      layer.uniforms.uTime.value = elapsed;
      layer.uniforms.uCoverage.value = coverages[i];
      layer.uniforms.uDensity.value = i === 0 ? 0.48 : i === 1 ? 0.70 : 0.90;
      layer.uniforms.uSunAlt.value = sunAltRad;
      layer.uniforms.uSunDir.value.copy(sunDir);
      layer.uniforms.uLightning.value = this.lightningFlash;
      layer.uniforms.uWindOffset.value.set(
        this.windAdvect.x * layer.speedMul,
        this.windAdvect.y * layer.speedMul
      );
    });

    const precip = Math.max(0, Number(s.precipMm || 0));
    const snowFrac = clamp(Number(s.snowFraction || 0), 0, 1);
    const rainInt = precip > 0.04 ? clamp(precip / 3.8, 0.16, 1) * (1 - snowFrac * 0.85) : 0;
    const snowInt = precip > 0.04 ? clamp(precip / 2.8, 0.22, 1) * snowFrac : 0;

    this.rainUniforms.uOpacity.value = rainInt * 0.62;
    this.rainUniforms.uLightning.value = this.lightningFlash;
    this.rainLines.visible = rainInt > 0.01;

    this.snowUniforms.uOpacity.value = snowInt * 0.86;
    this.snowUniforms.uTime.value = elapsed;
    this.snowPoints.visible = snowInt > 0.01;

    const wx = Math.sin(windRad) * Number(s.windKmh || 10) * 0.08 * motionScale;
    const wz = Math.cos(windRad) * Number(s.windKmh || 10) * 0.06 * motionScale;

    if (rainInt > 0.01) {
      const posAttr = this.rainLines.geometry.attributes.position;
      const count = this.quality.rainCount;
      const fallRate = 17 + rainInt * 15;
      const streakSlopeX = -wx * 0.045;
      const streakSlopeZ = -wz * 0.03;

      for (let i = 0; i < count; i++) {
        let hx = this.rainHeads[i * 3] + wx * dt * 2.2;
        let hy = this.rainHeads[i * 3 + 1] - fallRate * dt;
        let hz = this.rainHeads[i * 3 + 2] + wz * dt * 1.4;
        if (hy < -1) hy = 21;
        if (hx > 17) hx -= 34;
        else if (hx < -17) hx += 34;
        if (hz > -1.5) hz -= 26;
        else if (hz < -28) hz += 26;

        this.rainHeads[i * 3] = hx;
        this.rainHeads[i * 3 + 1] = hy;
        this.rainHeads[i * 3 + 2] = hz;

        const len = this.rainLengths[i] * (0.85 + rainInt * 0.55);
        posAttr.setXYZ(i * 2, hx, hy, hz);
        posAttr.setXYZ(i * 2 + 1, hx + streakSlopeX, hy + len, hz + streakSlopeZ);
      }
      posAttr.needsUpdate = true;
    }

    if (snowInt > 0.01) {
      const pos = this.snowPoints.geometry.attributes.position;
      const count = this.quality.snowCount;
      for (let i = 0; i < count; i++) {
        const seed = this.snowSeeds[i] * 6.2831;
        const swirl = Math.sin(elapsed * 1.8 + seed) * 0.9;
        let x = pos.getX(i) + (wx * 1.5 + swirl) * dt;
        let y = pos.getY(i) - (2.1 + snowInt * 2.2) * dt;
        let z = pos.getZ(i) + (wz * 1.1 + Math.cos(elapsed * 1.4 + seed) * 0.6) * dt;
        if (y < -1) y = 21;
        if (x > 18) x -= 36;
        else if (x < -18) x += 36;
        if (z > -1.5) z -= 28;
        else if (z < -29.5) z += 28;
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
    }

    if (this.postUniforms) {
      this.postUniforms.uTime.value = elapsed;
      this.postUniforms.uRainGlass.value = this.quality.enableRefraction ? rainInt : 0;
      const sunnyBloom = s.sunAltDeg > 2 && cloudTotal < 0.55 ? 0.32 : 0.14;
      this.postUniforms.uBloomStrength.value = sunnyBloom + this.lightningFlash * 0.65;
    }
  }

  renderFrame() {
    if (!this.renderer) return;
    if (this.quality.enablePostProcess && this.renderTarget && this.postScene) {
      this.renderer.setRenderTarget(this.renderTarget);
      this.renderer.render(this.scene, this.camera);
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.postScene, this.postCam);
    } else {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    }
  }
}

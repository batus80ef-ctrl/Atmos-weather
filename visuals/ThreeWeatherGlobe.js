/**
 * ThreeWeatherGlobe.js — High-Precision Interactive 3D Earth Weather Globe
 * Features:
 * - Zero-seam 3D Cartesian FBM noise shader (eliminates atan +-pi branch cut seams)
 * - Natural Earth 110m vector coastlines + country borders + bathymetry + latitude biome relief
 * - Interactive 3D layer switcher (Satellite & Streamlines / Thermal Anomaly / Radar & Clouds)
 * - 2D projected floating city beacons over front hemisphere + clickable quick-jump HUD
 * - Animated 3D wind streamline ribbons + flowing particle tracers + starfield backdrop
 */

import * as THREE from 'three';
import { QUALITY_PRESETS, probeWebGLSupport } from '../services/qualityProfile.js';
import { WORLD_LAND_TOPO, WORLD_COUNTRIES_TOPO, decodeTopoArcs, extractRingFromArcIndices } from './worldAtlasData.js';

const PRESET_MARKERS = [
  { name: 'İstanbul', lat: 41.0082, lon: 28.9784, elevation: 39 },
  { name: 'Ankara', lat: 39.9334, lon: 32.8597, elevation: 938 },
  { name: 'İzmir', lat: 38.4237, lon: 27.1428, elevation: 25 },
  { name: 'Erzurum', lat: 39.9043, lon: 41.2679, elevation: 1890 },
  { name: 'Uludağ', lat: 40.0706, lon: 29.2211, elevation: 2543 },
  { name: 'Antalya', lat: 36.8969, lon: 30.7133, elevation: 30 },
  { name: 'Trabzon', lat: 41.0027, lon: 39.7168, elevation: 37 },
  { name: 'Zürih', lat: 47.3769, lon: 8.5417, elevation: 408 }
];

const URBAN_HUBS = [
  [41.0, 29.0], [39.9, 32.8], [38.4, 27.1], [37.0, 35.3], [36.9, 30.7],
  [37.98, 23.7], [41.9, 12.5], [48.85, 2.35], [51.5, -0.1], [52.5, 13.4],
  [55.75, 37.6], [30.0, 31.2], [25.2, 55.3], [40.4, -3.7], [40.7, -74.0],
  [35.7, 139.7], [31.2, 121.5], [40.4, 49.8], [41.7, 44.8], [44.4, 26.1],
  [59.3, 18.0], [48.2, 16.4], [50.1, 14.4], [36.8, 10.2], [33.9, 35.5]
];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// Match THREE.SphereGeometry equirectangular UV mapping (u = (lon+180)/360, v = (lat+90)/180)
function latLonToVec3(latDeg, lonDeg, radius = 1) {
  const phi = (90 - latDeg) * (Math.PI / 180);
  const theta = (lonDeg + 180) * (Math.PI / 180);
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

function buildEarthTexture(width = 2048, height = 1024) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // Deep bathymetric ocean gradient
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0.0, '#0a2244');
  oceanGrad.addColorStop(0.18, '#061a36');
  oceanGrad.addColorStop(0.50, '#04142c');
  oceanGrad.addColorStop(0.82, '#061a36');
  oceanGrad.addColorStop(1.0, '#0a2244');
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  const toX = (lon) => ((lon + 180) / 360) * width;
  const toY = (lat) => ((90 - lat) / 180) * height;

  // Ultra-subtle lat/lon micro-graticule
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
  ctx.lineWidth = Math.max(0.75, width / 2000);
  for (let lon = -165; lon <= 165; lon += 15) {
    const x = toX(lon);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = toY(lat);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Decode Natural Earth 110m landmasses
  const landArcs = decodeTopoArcs(WORLD_LAND_TOPO);
  const traceRing = (pts) => {
    if (!pts.length) return;
    ctx.moveTo(toX(pts[0][0]), toY(pts[0][1]));
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(toX(pts[i][0]), toY(pts[i][1]));
    }
    ctx.closePath();
  };

  ctx.beginPath();
  for (const g of WORLD_LAND_TOPO.rings) {
    if (g.t === 0) {
      g.a.forEach((ringArcs) => traceRing(extractRingFromArcIndices(ringArcs, landArcs)));
    } else {
      g.a.forEach((poly) => poly.forEach((ringArcs) => traceRing(extractRingFromArcIndices(ringArcs, landArcs))));
    }
  }

  // Shallow continental shelf turquoise halo outside coastlines
  ctx.save();
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.28)';
  ctx.lineWidth = width / 220;
  ctx.stroke();
  ctx.restore();

  // Crisp, vivid natural biome gradient across latitudes (Polar -> Temperate -> Subtropical -> Tropics)
  const landGrad = ctx.createLinearGradient(0, 0, 0, height);
  landGrad.addColorStop(0.0, '#3a4e68'); // Arctic ice sheet / tundra
  landGrad.addColorStop(0.14, '#243c44'); // Boreal pine
  landGrad.addColorStop(0.28, '#1a4236'); // Temperate Mediterranean / Europe forest
  landGrad.addColorStop(0.36, '#314434'); // Arid subtropical belt (Sahara/Arabia)
  landGrad.addColorStop(0.49, '#143c2e'); // Equatorial rainforest
  landGrad.addColorStop(0.64, '#284235'); // Southern savanna
  landGrad.addColorStop(0.84, '#233b48'); // Sub-antarctic
  landGrad.addColorStop(1.0, '#4a607a'); // Antarctic ice
  ctx.fillStyle = landGrad;
  ctx.fill('evenodd');

  // High-contrast crisp shoreline vector outline
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
  ctx.lineWidth = Math.max(1.1, width / 1100);
  ctx.stroke();

  // Internal country borders
  const borderArcs = decodeTopoArcs(WORLD_COUNTRIES_TOPO);
  ctx.beginPath();
  for (const g of WORLD_COUNTRIES_TOPO.geometries) {
    if (g.t === 0) {
      g.a.forEach((ringArcs) => traceRing(extractRingFromArcIndices(ringArcs, borderArcs)));
    } else {
      g.a.forEach((poly) => poly.forEach((ringArcs) => traceRing(extractRingFromArcIndices(ringArcs, borderArcs))));
    }
  }
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.24)';
  ctx.lineWidth = Math.max(0.65, width / 2100);
  ctx.stroke();

  // Warm city light clusters
  for (const [lat, lon] of URBAN_HUBS) {
    const cx = toX(lon);
    const cy = toY(lat);
    const rad = width * 0.0085;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, 'rgba(254, 240, 138, 0.85)');
    g.addColorStop(0.35, 'rgba(251, 146, 60, 0.34)');
    g.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false; // Zero UV seam artifacts at u=0/1 wrap boundary!
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const GLOBE_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec2 vUv;

void main() {
  vUv = uv;
  vLocalPos = normalize(position);
  vNormal = normalize(normalMatrix * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Seam-free 3D Cartesian FBM noise shader (never touches atan branch cut!)
const GLOBE_FRAG = /* glsl */ `
precision highp float;

varying vec3 vNormal;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec2 vUv;

uniform sampler2D uEarthTex;
uniform float uTime;
uniform float uBaseTemp;
uniform float uCloudCover;
uniform float uPrecip;
uniform float uLayerMode;
uniform vec3 uActiveDir;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);

  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);

  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

float fbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p = p * 2.07 + vec3(1.3, 0.7, 2.1);
    a *= 0.5;
  }
  return v;
}

vec3 tempPalette(float tC) {
  float k = clamp((tC + 14.0) / 48.0, 0.0, 1.0);
  vec3 cold = vec3(0.16, 0.56, 1.0);
  vec3 cool = vec3(0.14, 0.85, 0.84);
  vec3 mild = vec3(0.96, 0.78, 0.20);
  vec3 hot = vec3(0.96, 0.26, 0.22);
  if (k < 0.34) return mix(cold, cool, k / 0.34);
  if (k < 0.67) return mix(cool, mild, (k - 0.34) / 0.33);
  return mix(mild, hot, (k - 0.67) / 0.33);
}

void main() {
  vec3 p = normalize(vLocalPos);
  vec3 earth = texture2D(uEarthTex, vUv).rgb;

  // Fine 3D relief micro-modulation so land never looks flat
  float terrainMicro = fbm3(p * 26.0);
  earth *= 0.92 + 0.16 * terrainMicro;

  // Spherical latitudinal + synoptic noise thermal field (0 meridian seam!)
  vec3 act = normalize(uActiveDir);
  float latBias = (asin(clamp(act.y, -1.0, 1.0)) - asin(clamp(p.y, -1.0, 1.0))) * 26.0;
  float thermalWave = (fbm3(p * 5.2 + vec3(uTime * 0.015, 0.0, -uTime * 0.012)) - 0.5) * 9.0;
  vec3 heatCol = tempPalette(uBaseTemp + latBias + thermalWave);

  // Layer modes: 0 = Satellite+Radar/Flow (clean crisp map), 1 = Thermal Heatmap, 2 = Cloud & Precip Focus
  float heatMix = (uLayerMode > 0.5 && uLayerMode < 1.5) ? 0.52 : 0.06;
  vec3 base = mix(earth, heatCol, heatMix);

  // Crisp wispy 3D rotating cloud deck (preserve coastlines & borders)
  vec3 cPos = p * 6.5 + vec3(-uTime * 0.028, uTime * 0.008, uTime * 0.022);
  float cWarp = fbm3(cPos * 0.65);
  float cloud = smoothstep(0.54 - uCloudCover * 0.18, 0.88, fbm3(cPos + cWarp * 0.75));
  float cloudAlpha = (uLayerMode > 1.5 ? 0.42 : 0.18) + uCloudCover * 0.24;
  base = mix(base, vec3(0.88, 0.95, 1.0), cloud * clamp(cloudAlpha, 0.08, 0.56));

  // Radar dBZ precipitation echoes when active or in Radar layer mode
  if (uPrecip > 0.05 || uLayerMode > 1.5) {
    float pField = fbm3(p * 11.0 + vec3(uTime * 0.04, -uTime * 0.02, 0.0));
    float pMask = smoothstep(0.58, 0.84, pField);
    vec3 echoCol = mix(vec3(0.16, 0.82, 0.62), vec3(0.98, 0.75, 0.14), smoothstep(0.72, 0.86, pField));
    float pStrength = uLayerMode > 1.5 ? clamp(0.28 + uPrecip * 0.12, 0.28, 0.72) : clamp(uPrecip * 0.16, 0.14, 0.55);
    base = mix(base, echoCol, pMask * pStrength);
  }

  // Seam-free geodesic beacon ring centered on active city
  float angDeg = degrees(acos(clamp(dot(p, act), -1.0, 1.0)));
  float pulse = 0.5 + 0.5 * sin(uTime * 3.5);
  float ring = smoothstep(0.32, 0.04, abs(angDeg - (1.05 + pulse * 0.75)));
  float core = smoothstep(0.72, 0.12, angDeg);
  base += vec3(0.28, 0.90, 1.0) * (ring * 0.75 + core * 0.48);

  // Crisp solar directional lighting + atmospheric Fresnel sapphire limb glow
  vec3 N = normalize(vNormal);
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 lightDir = normalize(vec3(0.48, 0.42, 0.78));
  float diff = 0.68 + 0.34 * max(dot(N, lightDir), 0.0);
  float fresnel = pow(1.0 - max(dot(N, viewDir), 0.0), 2.8);

  vec3 col = base * diff + vec3(0.22, 0.72, 1.0) * fresnel * 0.76;
  gl_FragColor = vec4(col, 1.0);
}
`;

export class ThreeWeatherGlobe {
  constructor(containerEl, { onSelectLocation = null, qualityPreset = null } = {}) {
    this.container = containerEl;
    this.onSelectLocation = onSelectLocation;
    this.quality = qualityPreset || QUALITY_PRESETS.high;
    this.active = false;
    this.running = false;
    this.rafId = null;
    this.isDegraded = false;

    this.lat = 41.0082;
    this.lon = 28.9784;
    this.cityName = 'İstanbul';
    this.weather = {
      tempC: 12,
      windKmh: 18,
      windDirDeg: 240,
      cloudPct: 35,
      precipMm: 0,
      layerMode: 0
    };

    this.currentQuat = new THREE.Quaternion();
    this.targetQuat = new THREE.Quaternion();
    this.distance = 2.05;
    this.targetDistance = 2.05;

    this.dragging = false;
    this.dragMoved = false;
    this.lastPtr = { x: 0, y: 0 };

    this.pinMeshes = [];
    this.pinBadges = [];
    this.streamlines = [];
    this.flowTracers = [];
    this.init();
  }

  init() {
    if (!this.container) return;
    const probe = probeWebGLSupport();
    if (!probe.supported) {
      this.renderFallbackCard();
      return;
    }

    try {
      this.container.innerHTML = '';
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'three-globe-canvas';
      this.canvas.style.touchAction = 'none';
      this.container.appendChild(this.canvas);

      // Floating 2D projected city pins layer
      this.pinLayerEl = document.createElement('div');
      this.pinLayerEl.className = 'globe-pin-layer';
      this.container.appendChild(this.pinLayerEl);

      // Top HUD: Title + Interactive 3D Layer Switcher + Preset City Chips
      this.hudEl = document.createElement('div');
      this.hudEl.className = 'globe-hud-overlay';
      this.hudEl.innerHTML = `
        <div class="globe-hud-left">
          <div class="globe-hud-badge">🌍 3D Canlı Küre • Sürükle / Yakınlaştır</div>
          <div class="globe-layer-pills" role="group" aria-label="Küre Katmanı">
            <button type="button" class="globe-layer-pill active" data-globe-layer="0">🛰️ Uydu &amp; Akış</button>
            <button type="button" class="globe-layer-pill" data-globe-layer="1">🌡️ Termal</button>
            <button type="button" class="globe-layer-pill" data-globe-layer="2">🌧️ Radar &amp; Bulut</button>
          </div>
        </div>
        <div class="globe-city-chips">
          ${PRESET_MARKERS.map((m) => `<button type="button" class="globe-city-chip" data-lat="${m.lat}" data-lon="${m.lon}" data-name="${m.name}" data-elev="${m.elevation}">${m.name}</button>`).join('')}
        </div>
      `;
      this.container.appendChild(this.hudEl);

      this.hudEl.querySelectorAll('.globe-layer-pill').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const mode = Number(btn.dataset.globeLayer || 0);
          this.weather.layerMode = mode;
          if (this.globeUniforms) this.globeUniforms.uLayerMode.value = mode;
          this.hudEl.querySelectorAll('.globe-layer-pill').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      this.hudEl.querySelectorAll('.globe-city-chip').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const lat = Number(btn.dataset.lat);
          const lon = Number(btn.dataset.lon);
          const name = btn.dataset.name;
          const elev = Number(btn.dataset.elev);
          this.cityName = name;
          this.focusLatLon(lat, lon, 1.88, false);
          this.onSelectLocation?.(lat, lon, name, elev);
        });
      });

      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'default'
      });
      this.renderer.setClearColor(0x030916, 0.96);

      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 30);

      this.buildStarfield();

      this.globeGroup = new THREE.Group();
      this.scene.add(this.globeGroup);

      const texW = this.quality.id === 'high' ? 2048 : 1024;
      const earthTex = buildEarthTexture(texW, texW / 2);

      this.globeUniforms = {
        uEarthTex: { value: earthTex },
        uTime: { value: 0 },
        uBaseTemp: { value: 12 },
        uCloudCover: { value: 0.35 },
        uPrecip: { value: 0 },
        uLayerMode: { value: 0 },
        uActiveDir: { value: latLonToVec3(this.lat, this.lon, 1).normalize() }
      };

      const segs = this.quality.globeSegments || 64;
      this.globeMesh = new THREE.Mesh(
        new THREE.SphereGeometry(1, segs, segs),
        new THREE.ShaderMaterial({
          vertexShader: GLOBE_VERT,
          fragmentShader: GLOBE_FRAG,
          uniforms: this.globeUniforms
        })
      );
      this.globeGroup.add(this.globeMesh);

      // Soft sapphire outer atmosphere shell
      const haloGeo = new THREE.SphereGeometry(1.055, segs, segs);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.16,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      this.globeGroup.add(new THREE.Mesh(haloGeo, haloMat));

      this.buildCityPins();
      this.buildWindStreamlines();
      this.focusLatLon(this.lat, this.lon, 2.02, true);
      this.bindPointerEvents();
      this.resize();
    } catch (err) {
      console.warn('[ThreeWeatherGlobe] Init fallback:', err);
      this.renderFallbackCard();
    }
  }

  buildStarfield() {
    const starCount = 240;
    const pos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 6 + Math.random() * 8;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      pos[i * 3 + 1] = r * Math.cos(phi);
      pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xbae6fd, size: 0.035, transparent: true, opacity: 0.48 });
    this.scene.add(new THREE.Points(geo, mat));
  }

  renderFallbackCard() {
    this.isDegraded = true;
    if (!this.container) return;
    this.container.innerHTML = `<div class="empty-note">3D Küre için WebGL kullanılamıyor; Leaflet Radar görünümüne geçebilirsiniz.</div>`;
  }

  buildCityPins() {
    const pinGeo = new THREE.SphereGeometry(0.012, 10, 10);
    this.pinMeshes.forEach((m) => this.globeGroup.remove(m));
    this.pinMeshes = [];
    if (this.pinLayerEl) this.pinLayerEl.innerHTML = '';
    this.pinBadges = [];

    const createBadge = (marker, isActiveCustom = false) => {
      const mat = new THREE.MeshBasicMaterial({ color: isActiveCustom ? 0x38bdf8 : 0xfbbf24 });
      const mesh = new THREE.Mesh(pinGeo, mat);
      const localPos = latLonToVec3(marker.lat, marker.lon, 1.012);
      mesh.position.copy(localPos);
      mesh.userData = { ...marker, isActiveCustom };
      this.globeGroup.add(mesh);
      this.pinMeshes.push(mesh);

      if (this.pinLayerEl) {
        const badge = document.createElement('button');
        badge.type = 'button';
        badge.className = `globe-pin-badge${isActiveCustom ? ' active' : ''}`;
        badge.innerHTML = `<span class="globe-pin-dot"></span><span>${marker.name}</span>`;
        badge.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cityName = marker.name;
          this.focusLatLon(marker.lat, marker.lon, 1.88, false);
          this.onSelectLocation?.(marker.lat, marker.lon, marker.name, marker.elevation);
        });
        this.pinLayerEl.appendChild(badge);
        this.pinBadges.push({ el: badge, localPos: localPos.clone(), marker, isActiveCustom });
      }
    };

    PRESET_MARKERS.forEach((m) => createBadge(m, false));

    // Active custom station pin if not already in presets
    const nearPreset = PRESET_MARKERS.some(
      (p) => Math.hypot(p.lat - this.lat, p.lon - this.lon) < 0.25
    );
    if (!nearPreset && this.cityName) {
      createBadge({ name: this.cityName, lat: this.lat, lon: this.lon, elevation: 0 }, true);
    }
  }

  updateProjectedPins(w, h) {
    if (!this.pinBadges.length || !this.camera) return;
    const worldVec = new THREE.Vector3();
    const projected = [];
    for (const item of this.pinBadges) {
      const isMatch =
        item.isActiveCustom ||
        (Math.abs(item.marker.lat - this.lat) < 0.25 && Math.abs(item.marker.lon - this.lon) < 0.25);
      item.el.classList.toggle('active', isMatch);

      worldVec.copy(item.localPos).applyQuaternion(this.currentQuat);
      if (worldVec.z < 0.16) {
        item.el.style.display = 'none';
        continue;
      }
      const ndc = worldVec.clone().project(this.camera);
      const sx = (ndc.x * 0.5 + 0.5) * w;
      const sy = (-ndc.y * 0.5 + 0.5) * h;
      if (sx < -40 || sx > w + 40 || sy < 52 || sy > h + 20) {
        item.el.style.display = 'none';
        continue;
      }
      const horizonFade = clamp((worldVec.z - 0.16) / 0.22, 0.25, 1);
      projected.push({ item, sx, sy, horizonFade, isMatch });
    }

    // Prioritize active station & outer landmarks; collapse overlapping text into glowing dots
    projected.sort((a, b) => (b.isMatch ? 1 : 0) - (a.isMatch ? 1 : 0));
    const placedLabels = [];
    for (const p of projected) {
      const collides = placedLabels.some((o) => Math.abs(o.sx - p.sx) < 68 && Math.abs(o.sy - p.sy) < 22);
      p.item.el.classList.toggle('dot-only', collides && !p.isMatch);
      if (!collides || p.isMatch) placedLabels.push(p);
      p.item.el.style.display = 'inline-flex';
      p.item.el.style.opacity = p.horizonFade.toFixed(2);
      p.item.el.style.left = `${p.sx.toFixed(1)}px`;
      p.item.el.style.top = `${p.sy.toFixed(1)}px`;
    }
  }

  buildWindStreamlines() {
    this.streamlines.forEach((s) => this.globeGroup.remove(s.line));
    this.streamlines = [];
    if (this.flowPointsMesh) {
      this.globeGroup.remove(this.flowPointsMesh);
      this.flowPointsMesh = null;
    }
    this.flowTracers = [];

    const count = this.quality.streamlineCount || 52;
    const windRad = ((Number(this.weather.windDirDeg || 240) - 180) * Math.PI) / 180;
    const dLat = Math.cos(windRad) * 2.8;
    const dLon = Math.sin(windRad) * 3.4;

    const tracerPos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const baseLat = this.lat + (Math.random() - 0.5) * 28;
      const baseLon = this.lon + (Math.random() - 0.5) * 38;
      const pts = [];
      const steps = 10;
      for (let k = 0; k < steps; k++) {
        const t = k / (steps - 1);
        const curveLat = baseLat + dLat * t + Math.sin(t * Math.PI) * 0.65;
        const curveLon = baseLon + dLon * t;
        pts.push(latLonToVec3(curveLat, curveLon, 1.022 + Math.sin(t * Math.PI) * 0.01));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: i % 3 === 0 ? 0x38bdf8 : 0x7dd3fc,
        transparent: true,
        opacity: 0.45
      });
      const line = new THREE.Line(geo, mat);
      this.globeGroup.add(line);
      const phase = Math.random();
      this.streamlines.push({ line, mat, pts, phase: phase * Math.PI * 2 });

      const p0 = pts[Math.floor(phase * (pts.length - 1))];
      tracerPos[i * 3] = p0.x;
      tracerPos[i * 3 + 1] = p0.y;
      tracerPos[i * 3 + 2] = p0.z;
      this.flowTracers.push({ pts, phase });
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(tracerPos, 3));
    const pMat = new THREE.PointsMaterial({
      color: 0xe0f2fe,
      size: 0.016,
      transparent: true,
      opacity: 0.92
    });
    this.flowPointsMesh = new THREE.Points(pGeo, pMat);
    this.globeGroup.add(this.flowPointsMesh);
  }

  bindPointerEvents() {
    if (!this.canvas) return;
    this.raycaster = new THREE.Raycaster();

    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.dragMoved = false;
      this.lastPtr = { x: e.clientX, y: e.clientY };
      this.canvas.setPointerCapture?.(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastPtr.x;
      const dy = e.clientY - this.lastPtr.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) this.dragMoved = true;
      this.lastPtr = { x: e.clientX, y: e.clientY };

      const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), dx * 0.0055);
      const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), dy * 0.0055);
      this.targetQuat.premultiply(qYaw).premultiply(qPitch).normalize();
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.dragMoved) {
        this.handleCanvasClick(e);
      }
      this.dragging = false;
      this.canvas.releasePointerCapture?.(e.pointerId);
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.targetDistance = clamp(this.targetDistance + e.deltaY * 0.0012, 1.42, 3.6);
      },
      { passive: false }
    );

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.renderFallbackCard();
    });
  }

  handleCanvasClick(e) {
    if (!this.raycaster || !this.camera) return;
    const rect = this.canvas.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
    );
    this.raycaster.setFromCamera(mouse, this.camera);
    const hitPins = this.raycaster.intersectObjects(this.pinMeshes, false);
    if (hitPins.length > 0) {
      const m = hitPins[0].object.userData;
      this.cityName = m.name;
      this.focusLatLon(m.lat, m.lon, 1.88, false);
      this.onSelectLocation?.(m.lat, m.lon, m.name, m.elevation);
      return;
    }

    const hitGlobe = this.raycaster.intersectObject(this.globeMesh, false);
    if (hitGlobe.length > 0) {
      const p = hitGlobe[0].point.clone().applyMatrix4(this.globeGroup.matrixWorld.clone().invert()).normalize();
      const lat = (Math.asin(clamp(p.y, -1, 1)) * 180) / Math.PI;
      let lon = (Math.atan2(p.z, -p.x) * 180) / Math.PI - 180;
      if (lon < -180) lon += 360;
      this.cityName = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
      this.focusLatLon(lat, lon, 1.98, false);
      this.onSelectLocation?.(Number(lat.toFixed(3)), Number(lon.toFixed(3)), null, null);
    }
  }

  focusLatLon(lat, lon, distance = 2.02, immediate = false) {
    this.lat = lat;
    this.lon = lon;
    const dir = latLonToVec3(lat, lon, 1).normalize();
    if (this.globeUniforms) {
      this.globeUniforms.uActiveDir.value.copy(dir);
    }
    // Exact quaternion rotating `dir` so north points upright and target location faces camera (+Z)
    const q1 = new THREE.Quaternion().setFromUnitVectors(dir, new THREE.Vector3(0, 0, 1));
    const rotatedNorth = new THREE.Vector3(0, 1, 0).applyQuaternion(q1);
    const northProj = new THREE.Vector3(rotatedNorth.x, rotatedNorth.y, 0).normalize();
    const angleFix = Math.atan2(northProj.x, northProj.y);
    const qRoll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angleFix);
    this.targetQuat.copy(qRoll.multiply(q1)).normalize();

    this.targetDistance = clamp(distance, 1.42, 3.6);
    if (immediate) {
      this.currentQuat.copy(this.targetQuat);
      this.distance = this.targetDistance;
      if (this.globeGroup) this.globeGroup.quaternion.copy(this.currentQuat);
    }
  }

  updateWeatherData(data = {}) {
    Object.assign(this.weather, data);
    if (data.cityName) this.cityName = data.cityName;
    if (data.lat != null && data.lon != null) {
      const moved = Math.abs(data.lat - this.lat) > 0.1 || Math.abs(data.lon - this.lon) > 0.1;
      this.lat = data.lat;
      this.lon = data.lon;
      if (moved) {
        this.focusLatLon(this.lat, this.lon, this.targetDistance, false);
        this.buildCityPins();
      }
    }
    if (this.globeUniforms) {
      this.globeUniforms.uBaseTemp.value = Number(this.weather.tempC ?? 12);
      this.globeUniforms.uCloudCover.value = clamp(Number(this.weather.cloudPct ?? 35) / 100, 0, 1);
      this.globeUniforms.uPrecip.value = Number(this.weather.precipMm ?? 0);
      this.globeUniforms.uLayerMode.value = Number(this.weather.layerMode ?? 0);
      this.globeUniforms.uActiveDir.value.copy(latLonToVec3(this.lat, this.lon, 1).normalize());
    }
    this.buildWindStreamlines();
  }

  setQualityPreset(preset) {
    if (!preset) return;
    this.quality = preset;
    this.resize();
    this.buildWindStreamlines();
  }

  setActive(active) {
    this.active = Boolean(active);
    if (this.active && !this.isDegraded) {
      this.resize();
      if (!this.rafId) {
        this.running = true;
        this.loop(performance.now());
      }
    } else if (!this.active && this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
      this.running = false;
    }
  }

  resize() {
    if (this.isDegraded || !this.renderer || !this.container) return;
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(280, Math.floor(rect.width || this.container.clientWidth || 720));
    const h = Math.max(260, Math.floor(rect.height || this.container.clientHeight || 420));
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality.maxDpr || 1.5);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._vpW = w;
    this._vpH = h;
  }

  loop(now) {
    this.rafId = null;
    if (!this.active || this.isDegraded || document.hidden) return;
    const t = now * 0.001;

    this.currentQuat.slerp(this.targetQuat, 0.14);
    this.distance += (this.targetDistance - this.distance) * 0.14;

    this.globeGroup.quaternion.copy(this.currentQuat);
    this.camera.position.set(0, 0, this.distance);
    this.camera.lookAt(0, 0, 0);

    if (this.globeUniforms) this.globeUniforms.uTime.value = t;
    const windSpeedFactor = clamp(Number(this.weather.windKmh || 16) / 18, 0.5, 4.0);
    for (let i = 0; i < this.streamlines.length; i++) {
      const s = this.streamlines[i];
      s.mat.opacity = 0.22 + 0.48 * (0.5 + 0.5 * Math.sin(t * 2.5 * windSpeedFactor + s.phase));
    }

    if (this.flowPointsMesh && this.flowTracers.length) {
      const attr = this.flowPointsMesh.geometry.getAttribute('position');
      const arr = attr.array;
      for (let i = 0; i < this.flowTracers.length; i++) {
        const ft = this.flowTracers[i];
        const u = (ft.phase + t * 0.28 * windSpeedFactor) % 1;
        const fIdx = u * (ft.pts.length - 1);
        const i0 = Math.floor(fIdx);
        const i1 = Math.min(ft.pts.length - 1, i0 + 1);
        const frac = fIdx - i0;
        const a = ft.pts[i0];
        const b = ft.pts[i1];
        arr[i * 3] = a.x + (b.x - a.x) * frac;
        arr[i * 3 + 1] = a.y + (b.y - a.y) * frac;
        arr[i * 3 + 2] = a.z + (b.z - a.z) * frac;
      }
      attr.needsUpdate = true;
    }

    if (this._vpW && this._vpH) {
      this.updateProjectedPins(this._vpW, this._vpH);
    }

    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame((ts) => this.loop(ts));
  }
}

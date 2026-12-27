/**
 * ThreeWeatherGlobe.js — High-Precision Interactive 3D Earth Weather Globe
 * Features:
 * - Natural Earth 110m vector coastlines + country borders baked to crisp equirectangular Earth texture
 * - Bathymetric oceans, topographic continental shading & glowing urban city-lights
 * - Quaternion-based exact focusLatLon centering (immediate on open & preset snap)
 * - Live GLSL thermal gradient, Radar precip swirl, 3D glowing wind streamline arcs & Fresnel rim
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
  [35.7, 139.7], [31.2, 121.5], [40.4, 49.8], [41.7, 44.8], [44.4, 26.1]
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

  // Deep ocean bathymetric gradient
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0.0, '#091b34');
  oceanGrad.addColorStop(0.18, '#051226');
  oceanGrad.addColorStop(0.50, '#041022');
  oceanGrad.addColorStop(0.82, '#051226');
  oceanGrad.addColorStop(1.0, '#091b34');
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  const toX = (lon) => ((lon + 180) / 360) * width;
  const toY = (lat) => ((90 - lat) / 180) * height;

  // Faint scientific lat/lon graticule grid
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
  ctx.lineWidth = Math.max(0.8, width / 1800);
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

  // Decode Natural Earth 110m landmasses & render coastal shelf + terrain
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

  // Shallow continental shelf glow outside coastlines
  ctx.save();
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
  ctx.lineWidth = width / 260;
  ctx.stroke();
  ctx.restore();

  // Landmass fill with polar-to-equatorial shading
  const landGrad = ctx.createLinearGradient(0, 0, 0, height);
  landGrad.addColorStop(0.0, '#1e2c44');
  landGrad.addColorStop(0.24, '#13263c');
  landGrad.addColorStop(0.50, '#112938');
  landGrad.addColorStop(0.76, '#13263c');
  landGrad.addColorStop(1.0, '#1e2c44');
  ctx.fillStyle = landGrad;
  ctx.fill('evenodd');

  // Crisp bright coastal outline
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.55)';
  ctx.lineWidth = Math.max(1.0, width / 1150);
  ctx.stroke();

  // Internal country borders (ultra subtle technical line)
  const borderArcs = decodeTopoArcs(WORLD_COUNTRIES_TOPO);
  ctx.beginPath();
  for (const g of WORLD_COUNTRIES_TOPO.geometries) {
    if (g.t === 0) {
      g.a.forEach((ringArcs) => traceRing(extractRingFromArcIndices(ringArcs, borderArcs)));
    } else {
      g.a.forEach((poly) => poly.forEach((ringArcs) => traceRing(extractRingFromArcIndices(ringArcs, borderArcs))));
    }
  }
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.20)';
  ctx.lineWidth = Math.max(0.6, width / 2200);
  ctx.stroke();

  // Urban night illumination clusters
  for (const [lat, lon] of URBAN_HUBS) {
    const cx = toX(lon);
    const cy = toY(lat);
    const rad = width * 0.011;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, 'rgba(253, 224, 71, 0.72)');
    g.addColorStop(0.35, 'rgba(251, 146, 60, 0.28)');
    g.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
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
uniform vec2 uActiveLatLon;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 41.2);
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
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p *= 2.05;
    a *= 0.5;
  }
  return v;
}

vec2 posToLatLon(vec3 p) {
  float lat = degrees(asin(clamp(p.y, -1.0, 1.0)));
  float lon = degrees(atan(p.z, -p.x)) - 180.0;
  if (lon < -180.0) lon += 360.0;
  return vec2(lat, lon);
}

vec3 tempPalette(float tC) {
  float k = clamp((tC + 15.0) / 50.0, 0.0, 1.0);
  vec3 cold = vec3(0.18, 0.54, 1.0);
  vec3 cool = vec3(0.16, 0.84, 0.82);
  vec3 mild = vec3(0.95, 0.78, 0.22);
  vec3 hot = vec3(0.96, 0.28, 0.22);
  if (k < 0.35) return mix(cold, cool, k / 0.35);
  if (k < 0.68) return mix(cool, mild, (k - 0.35) / 0.33);
  return mix(mild, hot, (k - 0.68) / 0.32);
}

void main() {
  vec2 ll = posToLatLon(vLocalPos);
  vec3 earth = texture2D(uEarthTex, vUv).rgb;

  // Regional thermal heatmap overlay
  float latDelta = (uActiveLatLon.x - ll.x) * 0.45;
  float fieldNoise = (fbm(vec2(ll.y * 0.08 + uTime * 0.012, ll.x * 0.08)) - 0.5) * 7.5;
  vec3 heatCol = tempPalette(uBaseTemp + latDelta + fieldNoise);
  float heatMix = uLayerMode > 1.5 ? 0.46 : 0.16;
  vec3 base = mix(earth, heatCol, heatMix);

  // Swirling volumetric synoptic cloud & precip echo overlay
  vec2 swirlUv = vec2(ll.y * 0.065 - uTime * 0.02, ll.x * 0.065 + sin(uTime * 0.15) * 0.03);
  float cloud = smoothstep(0.46 - uCloudCover * 0.18, 0.84, fbm(swirlUv));
  base = mix(base, vec3(0.86, 0.94, 1.0), cloud * (0.20 + uCloudCover * 0.32));

  if (uPrecip > 0.08) {
    float precipCell = smoothstep(0.60, 0.88, fbm(swirlUv * 1.9 + vec2(uTime * 0.035, 0.0)));
    base = mix(base, vec3(0.20, 0.84, 1.0), precipCell * clamp(uPrecip / 4.0, 0.12, 0.62));
  }

  // Active station pulsing target reticle
  float dStation = length((ll - uActiveLatLon) * vec2(1.0, cos(radians(uActiveLatLon.x))));
  float pulse = 0.5 + 0.5 * sin(uTime * 3.8);
  float ring = smoothstep(0.38, 0.05, abs(dStation - (1.1 + pulse * 0.7)));
  float core = smoothstep(0.75, 0.15, dStation);
  base += vec3(0.25, 0.90, 1.0) * (ring * 0.65 + core * 0.42);

  // Specular ocean glint + Fresnel atmospheric blue rim
  vec3 N = normalize(vNormal);
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 lightDir = normalize(vec3(0.55, 0.45, 0.72));
  float diff = 0.62 + 0.38 * max(dot(N, lightDir), 0.0);
  float fresnel = pow(1.0 - max(dot(N, viewDir), 0.0), 3.2);

  vec3 col = base * diff + vec3(0.24, 0.74, 1.0) * fresnel * 0.72;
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
    this.distance = 2.15;
    this.targetDistance = 2.15;

    this.dragging = false;
    this.dragMoved = false;
    this.lastPtr = { x: 0, y: 0 };

    this.pinMeshes = [];
    this.streamlines = [];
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

      this.hudEl = document.createElement('div');
      this.hudEl.className = 'globe-hud-overlay';
      this.hudEl.innerHTML = `
        <div class="globe-hud-badge">🌍 3D Canlı Akış Küresi • Döndür / Yakınlaştır / Şehre Tıkla</div>
        <div class="globe-city-chips">
          ${PRESET_MARKERS.map((m) => `<button type="button" class="globe-city-chip" data-lat="${m.lat}" data-lon="${m.lon}" data-name="${m.name}" data-elev="${m.elevation}">${m.name}</button>`).join('')}
        </div>
      `;
      this.container.appendChild(this.hudEl);

      this.hudEl.querySelectorAll('.globe-city-chip').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const lat = Number(btn.dataset.lat);
          const lon = Number(btn.dataset.lon);
          const name = btn.dataset.name;
          const elev = Number(btn.dataset.elev);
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
      this.renderer.setClearColor(0x030712, 0.92);

      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 30);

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
        uActiveLatLon: { value: new THREE.Vector2(this.lat, this.lon) }
      };

      const segs = this.quality.globeSegments || 56;
      this.globeMesh = new THREE.Mesh(
        new THREE.SphereGeometry(1, segs, segs),
        new THREE.ShaderMaterial({
          vertexShader: GLOBE_VERT,
          fragmentShader: GLOBE_FRAG,
          uniforms: this.globeUniforms
        })
      );
      this.globeGroup.add(this.globeMesh);

      const haloGeo = new THREE.SphereGeometry(1.06, segs, segs);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.14,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      this.globeGroup.add(new THREE.Mesh(haloGeo, haloMat));

      this.buildCityPins();
      this.buildWindStreamlines();
      this.focusLatLon(this.lat, this.lon, 2.05, true);
      this.bindPointerEvents();
      this.resize();
    } catch (err) {
      console.warn('[ThreeWeatherGlobe] Init fallback:', err);
      this.renderFallbackCard();
    }
  }

  renderFallbackCard() {
    this.isDegraded = true;
    if (!this.container) return;
    this.container.innerHTML = `<div class="empty-note">3D Küre için WebGL kullanılamıyor; Leaflet Radar görünümüne geçebilirsiniz.</div>`;
  }

  buildCityPins() {
    const pinGeo = new THREE.SphereGeometry(0.015, 12, 12);
    PRESET_MARKERS.forEach((m) => {
      const mat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
      const mesh = new THREE.Mesh(pinGeo, mat);
      mesh.position.copy(latLonToVec3(m.lat, m.lon, 1.012));
      mesh.userData = { ...m };
      this.globeGroup.add(mesh);
      this.pinMeshes.push(mesh);
    });
  }

  buildWindStreamlines() {
    this.streamlines.forEach((s) => this.globeGroup.remove(s.line));
    this.streamlines = [];

    const count = this.quality.streamlineCount || 44;
    const windRad = ((Number(this.weather.windDirDeg || 240) - 180) * Math.PI) / 180;
    const dLat = Math.cos(windRad) * 2.3;
    const dLon = Math.sin(windRad) * 2.9;

    for (let i = 0; i < count; i++) {
      const baseLat = this.lat + (Math.random() - 0.5) * 26;
      const baseLon = this.lon + (Math.random() - 0.5) * 34;
      const pts = [];
      const steps = 8;
      for (let k = 0; k < steps; k++) {
        const t = k / (steps - 1);
        const curveLat = baseLat + dLat * t + Math.sin(t * Math.PI) * 0.7;
        const curveLon = baseLon + dLon * t;
        pts.push(latLonToVec3(curveLat, curveLon, 1.02 + Math.sin(t * Math.PI) * 0.01));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: i % 3 === 0 ? 0x38bdf8 : 0x67e8f9,
        transparent: true,
        opacity: 0.52
      });
      const line = new THREE.Line(geo, mat);
      this.globeGroup.add(line);
      this.streamlines.push({ line, mat, phase: Math.random() * Math.PI * 2 });
    }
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
      this.focusLatLon(lat, lon, 1.98, false);
      this.onSelectLocation?.(Number(lat.toFixed(3)), Number(lon.toFixed(3)), null, null);
    }
  }

  focusLatLon(lat, lon, distance = 2.05, immediate = false) {
    this.lat = lat;
    this.lon = lon;
    if (this.globeUniforms) {
      this.globeUniforms.uActiveLatLon.value.set(lat, lon);
    }
    const dir = latLonToVec3(lat, lon, 1).normalize();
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
    if (data.lat != null && data.lon != null) {
      const moved = Math.abs(data.lat - this.lat) > 0.1 || Math.abs(data.lon - this.lon) > 0.1;
      this.lat = data.lat;
      this.lon = data.lon;
      if (moved) this.focusLatLon(this.lat, this.lon, this.targetDistance, false);
    }
    if (this.globeUniforms) {
      this.globeUniforms.uBaseTemp.value = Number(this.weather.tempC ?? 12);
      this.globeUniforms.uCloudCover.value = clamp(Number(this.weather.cloudPct ?? 35) / 100, 0, 1);
      this.globeUniforms.uPrecip.value = Number(this.weather.precipMm ?? 0);
      this.globeUniforms.uLayerMode.value = Number(this.weather.layerMode ?? 0);
      this.globeUniforms.uActiveLatLon.value.set(this.lat, this.lon);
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
      s.mat.opacity = 0.25 + 0.58 * (0.5 + 0.5 * Math.sin(t * 2.8 * windSpeedFactor + s.phase));
    }

    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame((ts) => this.loop(ts));
  }
}

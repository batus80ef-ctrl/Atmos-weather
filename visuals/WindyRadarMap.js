/**
 * @file visuals/WindyRadarMap.js
 * Next-Gen Operational Synoptic & Weather Radar Engine:
 * - Leaflet.js + CartoDB Dark Matter (dark_all) basemap with cities, borders, roads & seas
 * - Live RainViewer Weather Radar tile frames + past-frame playback + IR cloud option
 * - Viewport Open-Meteo multi-point grid (6x7) with Bilinear Interpolation
 * - Smooth curved Windy-style wind streamlines across 10m Surface, 850 hPa, and 500 hPa
 * - Marching Squares MSL Isobars (2 hPa / 4 hPa) with labels & local A (Low) / Y (High) centers
 * - Click-to-inspect floating point telemetry + 2-point route picker + hover crosshair
 */

import {
  clamp,
  safeNum,
  PRESET_LOCATIONS,
  fetchRainViewerMetadata,
  fetchSynopticGrid,
  fetchPointSpotWeather
} from '../services/weatherService.js';

// Marching Squares edge index lookup per 4-bit case (TL=8, TR=4, BR=2, BL=1)
// Edges: 0=Top, 1=Right, 2=Bottom, 3=Left
const MS_EDGE_TABLE = {
  0: [],
  1: [[3, 2]],
  2: [[2, 1]],
  3: [[3, 1]],
  4: [[0, 1]],
  5: [[3, 0], [2, 1]],
  6: [[0, 2]],
  7: [[3, 0]],
  8: [[3, 0]],
  9: [[0, 2]],
  10: [[0, 1], [3, 2]],
  11: [[0, 1]],
  12: [[3, 1]],
  13: [[2, 1]],
  14: [[3, 2]],
  15: []
};

export class WindyRadarMap {
  constructor(canvas, { onSelectLocation, onInspectPoint, onRoutePointsReady, onHoverTelemetry, onRainViewerReady, onGridStatus } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wrapEl = canvas.parentElement;
    this.leafletHost = document.getElementById('leaflet-map');

    this.onSelectLocation = onSelectLocation;
    this.onInspectPoint = onInspectPoint;
    this.onRoutePointsReady = onRoutePointsReady;
    this.onHoverTelemetry = onHoverTelemetry;
    this.onRainViewerReady = onRainViewerReady;
    this.onGridStatus = onGridStatus;

    this.centerLat = 39.8;
    this.centerLon = 32.6;
    this.zoom = 6;

    this.activeLayer = 'radar'; // 'radar' | 'wind' | 'temp' | 'snow'
    this.windLevel = '10m'; // '10m' | '850hPa' | '500hPa'
    this.showIsobars = true;
    this.showSatOverlay = false;
    this.routeMode = false;
    this.routeStart = null;
    this.routeEnd = null;
    this.routeWaypoints = [];
    this.routeGeometry = [];
    this.paused = false;

    this.selectedMarker = { lat: 41.0082, lon: 28.9784, name: 'İstanbul' };
    this.inspectedPoint = null;
    this.weatherField = {
      tempC: 8,
      windKmh: 16,
      windDirDeg: 225,
      wind850Kmh: 36,
      wind850DirDeg: 248,
      wind500Kmh: 64,
      wind500DirDeg: 265,
      precipMm: 0.2,
      snowDepthCm: 1,
      snowFraction: 0.2,
      pressureHpa: 1014,
      hourOffset: 0
    };

    // Synoptic Spatial Grid from Open-Meteo
    this.gridData = null;
    this.gridFetchTimer = null;
    this.pressureCenters = [];

    // RainViewer State
    this.rvMeta = { host: null, radarFrames: [], satelliteFrames: [] };
    this.activeRadarFrameIdx = -1;
    this.rvRadarLayer = null;
    this.rvSatLayer = null;
    this.rvTimer = null;

    // Leaflet instance & vector layers
    this.map = null;
    this.routePolylineLayer = null;
    this.routeMarkersLayer = null;

    // Wind streamlines + scalar overlay
    this.particles = [];
    this.rafId = null;
    this.lastTs = 0;
    this.hoverPos = null;
    this.width = 800;
    this.height = 460;
    this.inViewport = true;
    this.tabActive = false;
    this.initialized = false;

    this.trailCanvas = document.createElement('canvas');
    this.trailCtx = this.trailCanvas.getContext('2d');
    this.scalarCanvas = document.createElement('canvas');
    this.scalarCtx = this.scalarCanvas.getContext('2d');
    this.scalarDirty = true;

    this._initParticles(window.innerWidth < 768 ? 340 : 680);
  }

  setTabActive(active) {
    this.tabActive = Boolean(active);
    if (this.tabActive) {
      if (!this.initialized) {
        this.initialized = true;
        this._initLeaflet();
        this._bindEvents();
        this._loadRainViewer();
        this._scheduleGridFetch(150);
      }
      this.resize();
      if (this.map) {
        this.map.setView([this.centerLat, this.centerLon], Math.round(this.zoom), { animate: false });
      }
      this.lastTs = 0;
      this.start();
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _initLeaflet() {
    if (typeof window.L === 'undefined' || !this.leafletHost) return;
    const L = window.L;

    this.map = L.map(this.leafletHost, {
      center: [this.centerLat, this.centerLon],
      zoom: Math.round(this.zoom),
      minZoom: 3,
      maxZoom: 14,
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
      worldCopyJump: false
    });

    // WebView/browser resilient dual-provider basemap:
    // Tries CartoDB Dark Matter on WebView/https (or Esri fallback automatically on error)
    this.tileFallbackActive = false;
    let cartoErrs = 0;
    let esriErrs = 0;
    const preferEsriPrimary = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';

    const attachEsriLayers = () => {
      const eBase = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
        { maxNativeZoom: 16, maxZoom: 19, attribution: 'Esri Dark Gray | RainViewer | Open-Meteo' }
      ).addTo(this.map);
      const eRef = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
        { maxNativeZoom: 16, maxZoom: 19, opacity: 0.78 }
      ).addTo(this.map);
      eBase.on('tileload', () => {
        esriErrs = 0;
        this.tileFallbackActive = false;
      });
      eBase.on('tileerror', () => {
        esriErrs++;
        if (esriErrs >= 4) {
          this.tileFallbackActive = true;
          if (this.map.hasLayer(eBase)) this.map.removeLayer(eBase);
          if (this.map.hasLayer(eRef)) this.map.removeLayer(eRef);
        }
      });
    };

    if (preferEsriPrimary) {
      // On desktop/localhost Electron-Chromium, Esri loads cleanly; also keep CartoDB helper if Esri offline
      attachEsriLayers();
    } else {
      const cartoLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        subdomains: 'abcd',
        maxZoom: 19,
        crossOrigin: false,
        attribution: '&copy; CARTO | OpenStreetMap | RainViewer'
      }).addTo(this.map);
      cartoLayer.on('tileload', () => {
        cartoErrs = 0;
        this.tileFallbackActive = false;
      });
      cartoLayer.on('tileerror', () => {
        cartoErrs++;
        if (cartoErrs >= 4) {
          if (this.map.hasLayer(cartoLayer)) this.map.removeLayer(cartoLayer);
          attachEsriLayers();
        }
      });
    }

    // Move canvas pointer-events through so Leaflet handles pan/zoom seamlessly
    this.canvas.style.pointerEvents = 'none';

    this.map.on('move zoom', () => {
      const c = this.map.getCenter();
      this.centerLat = c.lat;
      this.centerLon = c.lng;
      this.zoom = this.map.getZoom();
      this._clearTrails();
      this.scalarDirty = true;
    });

    this.map.on('moveend zoomend', () => {
      this._scheduleGridFetch(600);
    });

    this.map.on('mousemove', (e) => {
      this.hoverPos = { x: e.containerPoint.x, y: e.containerPoint.y };
      if (this.onHoverTelemetry) {
        const s = this._sampleFieldAt(e.latlng.lat, e.latlng.lng);
        this.onHoverTelemetry({ lat: e.latlng.lat, lon: e.latlng.lng, ...s });
      }
    });

    this.map.on('mouseout', () => {
      this.hoverPos = null;
      if (this.onHoverTelemetry) this.onHoverTelemetry(null);
    });

    this.map.on('click', (e) => {
      this._handleMapClick(e.latlng.lat, e.latlng.lng);
    });
  }

  _bindEvents() {
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);

    this._onVisChange = () => {
      if (document.hidden) {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      } else if (this.inViewport && this.tabActive && !this.rafId) {
        this.lastTs = 0;
        this.start();
      }
    };
    document.addEventListener('visibilitychange', this._onVisChange);

    this._onOffline = () => {
      this.tileFallbackActive = true;
    };
    window.addEventListener('offline', this._onOffline);

    if (typeof IntersectionObserver !== 'undefined' && this.wrapEl) {
      this._io = new IntersectionObserver(
        (entries) => {
          this.inViewport = Boolean(entries[0]?.isIntersecting);
          if (!this.inViewport) {
            if (this.rafId) {
              cancelAnimationFrame(this.rafId);
              this.rafId = null;
            }
          } else if (!document.hidden && this.tabActive && !this.rafId) {
            this.lastTs = 0;
            this.start();
          }
        },
        { threshold: 0.02 }
      );
      this._io.observe(this.wrapEl);
    }

    // Fallback mouse interactions only when Leaflet failed to load (offline fallback mode)
    if (!this.map) {
      this.canvas.style.pointerEvents = 'auto';
      let dragging = false;
      let dragMoved = false;
      let dragStart = { x: 0, y: 0 };

      this.canvas.addEventListener('mousedown', (e) => {
        dragging = true;
        dragMoved = false;
        dragStart = { x: e.clientX, y: e.clientY };
      });
      this.canvas.addEventListener('mousemove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        this.hoverPos = { x, y };
        if (dragging) {
          const dx = e.clientX - dragStart.x;
          const dy = e.clientY - dragStart.y;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved = true;
          dragStart = { x: e.clientX, y: e.clientY };
          this._fallbackPanByPixels(dx, dy);
        } else if (this.onHoverTelemetry) {
          const { lat, lon } = this.screenToLatLon(x, y);
          this.onHoverTelemetry({ lat, lon, ...this._sampleFieldAt(lat, lon) });
        }
      });
      window.addEventListener('mouseup', () => {
        if (dragging && !dragMoved && this.hoverPos) {
          const { lat, lon } = this.screenToLatLon(this.hoverPos.x, this.hoverPos.y);
          this._handleMapClick(lat, lon);
        }
        dragging = false;
      });
      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.setZoom(this.zoom + (e.deltaY < 0 ? 1 : -1));
      }, { passive: false });
    }
  }

  async _loadRainViewer() {
    const meta = await fetchRainViewerMetadata();
    this.rvMeta = meta;
    if (meta.radarFrames.length > 0) {
      this.activeRadarFrameIdx = meta.radarFrames.length - 1;
      this._syncRainViewerLayers();
    }
    if (this.onRainViewerReady) {
      this.onRainViewerReady(meta, this.activeRadarFrameIdx);
    }
  }

  _syncRainViewerLayers() {
    if (!this.map || typeof window.L === 'undefined') return;
    const L = window.L;

    // Remove stale layers
    if (this.rvRadarLayer && this.map.hasLayer(this.rvRadarLayer)) {
      this.map.removeLayer(this.rvRadarLayer);
      this.rvRadarLayer = null;
    }
    if (this.rvSatLayer && this.map.hasLayer(this.rvSatLayer)) {
      this.map.removeLayer(this.rvSatLayer);
      this.rvSatLayer = null;
    }

    const host = this.rvMeta?.host;
    if (!host) return;

    // RainViewer IR cloud / satellite overlay when toggled
    if (this.showSatOverlay && this.rvMeta.satelliteFrames.length > 0) {
      const satFrame = this.rvMeta.satelliteFrames[this.rvMeta.satelliteFrames.length - 1];
      this.rvSatLayer = L.tileLayer(`${host}${satFrame.path}/256/{z}/{x}/{y}/0/0_0.png`, {
        opacity: 0.42,
        zIndex: 220,
        maxNativeZoom: 7,
        maxZoom: 14
      }).addTo(this.map);
    }

    // RainViewer Radar dBZ echoes (when radar layer active & timeline at now/past <= 0)
    const showLiveRadarTiles = this.activeLayer === 'radar' && safeNum(this.weatherField.hourOffset, 0) <= 0;
    if (showLiveRadarTiles && this.rvMeta.radarFrames.length > 0) {
      const fIdx = clamp(
        this.activeRadarFrameIdx >= 0 ? this.activeRadarFrameIdx : this.rvMeta.radarFrames.length - 1,
        0,
        this.rvMeta.radarFrames.length - 1
      );
      const frame = this.rvMeta.radarFrames[fIdx];
      if (frame?.path) {
        // Palette 6 (NEXRAD/Dark-tuned dBZ scale), smooth=1, snow=1
        this.rvRadarLayer = L.tileLayer(`${host}${frame.path}/256/{z}/{x}/{y}/6/1_1.png`, {
          opacity: 0.72,
          zIndex: 260,
          maxNativeZoom: 7,
          maxZoom: 14
        }).addTo(this.map);
      }
    }
  }

  setRainViewerFrame(frameIdx) {
    if (!this.rvMeta?.radarFrames?.length) return;
    this.activeRadarFrameIdx = clamp(frameIdx, 0, this.rvMeta.radarFrames.length - 1);
    this._syncRainViewerLayers();
    if (this.onRainViewerReady) {
      this.onRainViewerReady(this.rvMeta, this.activeRadarFrameIdx);
    }
  }

  setSatelliteOverlay(enabled) {
    this.showSatOverlay = Boolean(enabled);
    this._syncRainViewerLayers();
    this.scalarDirty = true;
  }

  _scheduleGridFetch(delayMs = 600) {
    if (!this.initialized) return;
    clearTimeout(this.gridFetchTimer);
    this.gridFetchTimer = setTimeout(() => this._refreshSynopticGrid(), delayMs);
  }

  async _refreshSynopticGrid() {
    let bounds;
    if (this.map) {
      const b = this.map.getBounds();
      bounds = {
        south: b.getSouth(),
        north: b.getNorth(),
        west: b.getWest(),
        east: b.getEast()
      };
    } else {
      const tl = this.screenToLatLon(0, 0);
      const br = this.screenToLatLon(this.width, this.height);
      bounds = {
        south: br.lat,
        north: tl.lat,
        west: tl.lon,
        east: br.lon
      };
    }

    const grid = await fetchSynopticGrid(bounds, {
      rows: 6,
      cols: 7,
      centerRef: this.weatherField
    });
    this.gridData = grid;
    this.scalarDirty = true;
    this._clearTrails();
    if (this.onGridStatus) this.onGridStatus(grid);
  }

  async _handleMapClick(lat, lon) {
    if (this.routeMode) {
      if (!this.routeStart || (this.routeStart && this.routeEnd)) {
        this.routeStart = { lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` };
        this.routeEnd = null;
        this.routeWaypoints = [];
        this.routeGeometry = [];
      } else {
        this.routeEnd = { lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` };
        if (this.onRoutePointsReady) {
          this.onRoutePointsReady(this.routeStart, this.routeEnd);
        }
      }
      return;
    }

    // Drop inspection pin & show floating glass spot telemetry card
    const instantSample = this._sampleFieldAt(lat, lon);
    this.inspectedPoint = {
      lat,
      lon,
      elevationM: Math.round(instantSample.elevationM),
      tempC: Number(instantSample.tempC.toFixed(1)),
      windKmh: Number(instantSample.wind10Kmh.toFixed(1)),
      windDirDeg: Math.round(instantSample.wind10DirDeg),
      windGustKmh: Number(instantSample.windGustKmh.toFixed(1)),
      wind850Kmh: Number(instantSample.wind850Kmh.toFixed(1)),
      wind500Kmh: Number(instantSample.wind500Kmh.toFixed(1)),
      precipMm: Number(instantSample.precipMm.toFixed(2)),
      snowDepthCm: Number(instantSample.snowCm.toFixed(1)),
      cape: Math.round(instantSample.cape),
      pressureHpa: Number(instantSample.pressureHpa.toFixed(1)),
      freezingLevelM: Math.round(instantSample.freezingLevelM),
      loadingSpot: true
    };
    if (this.onInspectPoint) this.onInspectPoint(this.inspectedPoint);

    const spot = await fetchPointSpotWeather(lat, lon, safeNum(this.weatherField.hourOffset, 0));
    if (spot && this.inspectedPoint && Math.abs(this.inspectedPoint.lat - lat) < 0.01) {
      this.inspectedPoint = { ...spot, loadingSpot: false };
      if (this.onInspectPoint) this.onInspectPoint(this.inspectedPoint);
    } else if (this.inspectedPoint) {
      this.inspectedPoint.loadingSpot = false;
      if (this.onInspectPoint) this.onInspectPoint(this.inspectedPoint);
    }
  }

  setCenter(lat, lon, name = null, zoom = null) {
    this.centerLat = clamp(lat, -78, 78);
    this.centerLon = clamp(lon, -179, 179);
    if (zoom !== null) this.zoom = clamp(zoom, 3, 14);
    this.selectedMarker = { lat, lon, name: name || `${lat.toFixed(2)}, ${lon.toFixed(2)}` };
    if (this.map) {
      this.map.setView([this.centerLat, this.centerLon], Math.round(this.zoom), { animate: true });
    }
    this._clearTrails();
    this.scalarDirty = true;
    this._scheduleGridFetch(200);
  }

  setZoom(nextZoom) {
    this.zoom = clamp(nextZoom, 3, 14);
    if (this.map) {
      this.map.setZoom(Math.round(this.zoom));
    }
    this._clearTrails();
    this.scalarDirty = true;
  }

  setLayer(layer) {
    this.activeLayer = layer;
    this._syncRainViewerLayers();
    this._clearTrails();
    this.scalarDirty = true;
  }

  setWindLevel(level) {
    if (level === '500hPa') this.windLevel = '500hPa';
    else if (level === '850hPa') this.windLevel = '850hPa';
    else this.windLevel = '10m';
    this._clearTrails();
    this.scalarDirty = true;
  }

  setIsobars(enabled) {
    this.showIsobars = Boolean(enabled);
    this.scalarDirty = true;
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  setRouteMode(enabled) {
    this.routeMode = Boolean(enabled);
    if (this.leafletHost) {
      this.leafletHost.style.cursor = this.routeMode ? 'crosshair' : 'grab';
    }
  }

  setRouteData(start, end, waypoints = [], geometryPoints = []) {
    this.routeStart = start;
    this.routeEnd = end;
    this.routeWaypoints = waypoints || [];
    this.routeGeometry = geometryPoints || [];
  }

  updateWeatherField(field) {
    const prevOff = this.weatherField.hourOffset;
    Object.assign(this.weatherField, field);
    if (prevOff !== this.weatherField.hourOffset) {
      this._syncRainViewerLayers();
    }
    this.scalarDirty = true;
  }

  _clearTrails() {
    if (this.trailCtx) {
      this.trailCtx.clearRect(0, 0, this.trailCanvas.width, this.trailCanvas.height);
    }
  }

  resize() {
    if (!this.canvas || !this.wrapEl) return;
    if (this.map) {
      this.map.invalidateSize({ animate: false });
    }
    const rect = this.wrapEl.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.width = Math.max(320, rect.width);
    this.height = Math.max(300, rect.height);
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.trailCanvas.width = this.width;
    this.trailCanvas.height = this.height;
    this.scalarCanvas.width = this.width;
    this.scalarCanvas.height = this.height;
    this.scalarDirty = true;
  }

  // Exact Leaflet container projection when Leaflet active, WebMercator fallback otherwise
  latLonToScreen(lat, lon) {
    if (this.map) {
      const pt = this.map.latLngToContainerPoint([clamp(lat, -84, 84), lon]);
      return { x: pt.x, y: pt.y };
    }
    const s = 256 * Math.pow(2, this.zoom);
    const ptX = ((lon + 180) / 360) * s;
    const sinL = Math.sin((clamp(lat, -84, 84) * Math.PI) / 180);
    const ptY = (0.5 - Math.log((1 + sinL) / (1 - sinL)) / (4 * Math.PI)) * s;

    const cX = ((this.centerLon + 180) / 360) * s;
    const cSin = Math.sin((clamp(this.centerLat, -84, 84) * Math.PI) / 180);
    const cY = (0.5 - Math.log((1 + cSin) / (1 - cSin)) / (4 * Math.PI)) * s;
    return { x: this.width / 2 + (ptX - cX), y: this.height / 2 + (ptY - cY) };
  }

  screenToLatLon(sx, sy) {
    if (this.map) {
      const ll = this.map.containerPointToLatLng([sx, sy]);
      return { lat: clamp(ll.lat, -84, 84), lon: clamp(ll.lng, -180, 180) };
    }
    const s = 256 * Math.pow(2, this.zoom);
    const cX = ((this.centerLon + 180) / 360) * s;
    const cSin = Math.sin((clamp(this.centerLat, -84, 84) * Math.PI) / 180);
    const cY = (0.5 - Math.log((1 + cSin) / (1 - cSin)) / (4 * Math.PI)) * s;
    const wx = cX + (sx - this.width / 2);
    const wy = cY + (sy - this.height / 2);
    const lon = clamp((wx / s) * 360 - 180, -180, 180);
    const n = Math.PI - (2 * Math.PI * wy) / s;
    const lat = clamp((180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), -82, 82);
    return { lat, lon };
  }

  _fallbackPanByPixels(dx, dy) {
    const s = 256 * Math.pow(2, this.zoom);
    const cX = ((this.centerLon + 180) / 360) * s - dx;
    const cSin = Math.sin((clamp(this.centerLat, -84, 84) * Math.PI) / 180);
    const cY = (0.5 - Math.log((1 + cSin) / (1 - cSin)) / (4 * Math.PI)) * s - dy;
    this.centerLon = clamp((cX / s) * 360 - 180, -179, 179);
    const n = Math.PI - (2 * Math.PI * cY) / s;
    this.centerLat = clamp((180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), -76, 76);
    this._clearTrails();
    this.scalarDirty = true;
    this._scheduleGridFetch(420);
  }

  _initParticles(count) {
    this.particles = Array.from({ length: count }, () => ({
      x: Math.random() * (this.width || 800),
      y: Math.random() * (this.height || 460),
      age: Math.floor(Math.random() * 65),
      maxAge: 52 + Math.floor(Math.random() * 50)
    }));
  }

  /**
   * Bilinear spatial interpolation across the fetched Open-Meteo 6x7 synoptic grid.
   * Interpolates wind vectors (u, v) cleanly to avoid 0/360 angular discontinuities.
   */
  _sampleFieldAt(lat, lon) {
    const g = this.gridData;
    const hourOffset = Math.round(safeNum(this.weatherField.hourOffset, 0));

    if (g && g.cells && g.cells.length === g.rows * g.cols && g.rows >= 2 && g.cols >= 2) {
      const hIdx = clamp(g.nowIdx + hourOffset, 0, g.times.length - 1);
      const fr = clamp(((lat - g.minLat) / Math.max(0.1, g.maxLat - g.minLat)) * (g.rows - 1), 0, g.rows - 1.0001);
      const fc = clamp(((lon - g.minLon) / Math.max(0.1, g.maxLon - g.minLon)) * (g.cols - 1), 0, g.cols - 1.0001);

      const r0 = Math.floor(fr);
      const c0 = Math.floor(fc);
      const r1 = Math.min(g.rows - 1, r0 + 1);
      const c1 = Math.min(g.cols - 1, c0 + 1);
      const dr = fr - r0;
      const dc = fc - c0;

      const c00 = g.cells[r0 * g.cols + c0];
      const c01 = g.cells[r0 * g.cols + c1];
      const c10 = g.cells[r1 * g.cols + c0];
      const c11 = g.cells[r1 * g.cols + c1];

      const bilerpVal = (field) => {
        const v00 = safeNum(c00.hourly[field]?.[hIdx], 0);
        const v01 = safeNum(c01.hourly[field]?.[hIdx], 0);
        const v10 = safeNum(c10.hourly[field]?.[hIdx], 0);
        const v11 = safeNum(c11.hourly[field]?.[hIdx], 0);
        return v00 * (1 - dr) * (1 - dc) + v01 * (1 - dr) * dc + v10 * dr * (1 - dc) + v11 * dr * dc;
      };

      const bilerpWindVec = (spdKey, dirKey) => {
        const toVec = (cell) => {
          const spd = clamp(safeNum(cell.hourly[spdKey]?.[hIdx], 0), 0, 260);
          const dir = safeNum(cell.hourly[dirKey]?.[hIdx], 220);
          const rad = ((dir + 180) * Math.PI) / 180;
          return { u: Math.sin(rad) * spd, v: -Math.cos(rad) * spd };
        };
        const p00 = toVec(c00), p01 = toVec(c01), p10 = toVec(c10), p11 = toVec(c11);
        const u = p00.u * (1 - dr) * (1 - dc) + p01.u * (1 - dr) * dc + p10.u * dr * (1 - dc) + p11.u * dr * dc;
        const v = p00.v * (1 - dr) * (1 - dc) + p01.v * (1 - dr) * dc + p10.v * dr * (1 - dc) + p11.v * dr * dc;
        const spd = Math.hypot(u, v);
        // Flow direction in meteorological FROM convention
        const dirDeg = ((Math.atan2(-u, v) * 180) / Math.PI + 360) % 360;
        return { u, v, spd, dirDeg };
      };

      const w10 = bilerpWindVec('wind_speed_10m', 'wind_direction_10m');
      const w850 = bilerpWindVec('wind_speed_850hPa', 'wind_direction_850hPa');
      const w500 = bilerpWindVec('wind_speed_500hPa', 'wind_direction_500hPa');

      const activeWind = this.windLevel === '500hPa' ? w500 : this.windLevel === '850hPa' ? w850 : w10;
      const elev =
        c00.elevation * (1 - dr) * (1 - dc) +
        c01.elevation * (1 - dr) * dc +
        c10.elevation * dr * (1 - dc) +
        c11.elevation * dr * dc;

      return {
        vx: activeWind.u,
        vy: activeWind.v,
        speedKmh: activeWind.spd,
        dirDeg: Math.round(activeWind.dirDeg),
        wind10Kmh: w10.spd,
        wind10DirDeg: w10.dirDeg,
        wind850Kmh: w850.spd,
        wind500Kmh: w500.spd,
        windGustKmh: bilerpVal('wind_gusts_10m'),
        tempC: bilerpVal('temperature_2m'),
        precipMm: Math.max(0, bilerpVal('precipitation')),
        snowCm: clamp(bilerpVal('snow_depth') * 100, 0, 300),
        pressureHpa: clamp(bilerpVal('pressure_msl'), 940, 1055),
        cape: Math.max(0, bilerpVal('cape')),
        freezingLevelM: clamp(bilerpVal('freezing_level_height'), 0, 5500),
        elevationM: Math.max(0, elev)
      };
    }

    // Smooth analytic fallback before first grid arrives
    const f = this.weatherField;
    const tShift = hourOffset * 0.14;
    const is850 = this.windLevel === '850hPa';
    const is500 = this.windLevel === '500hPa';
    const baseDir = is500
      ? safeNum(f.wind500DirDeg, safeNum(f.windDirDeg, 225) + 42)
      : is850
      ? safeNum(f.wind850DirDeg, safeNum(f.windDirDeg, 225) + 22)
      : safeNum(f.windDirDeg, 225);
    const baseSpd = is500
      ? safeNum(f.wind500Kmh, safeNum(f.windKmh, 16) * 2.8)
      : is850
      ? safeNum(f.wind850Kmh, safeNum(f.windKmh, 16) * 1.85)
      : safeNum(f.windKmh, 16);

    const swirl = Math.sin(lat * 0.25 + lon * 0.19 - tShift) * 20;
    const dirDeg = (baseDir + swirl + 360) % 360;
    const rad = ((dirDeg + 180) * Math.PI) / 180;
    const spd = clamp(baseSpd * (0.88 + 0.24 * Math.cos(lat * 0.3 - lon * 0.22 + tShift)), 2, 200);
    const tempC = safeNum(f.tempC, 8) - (lat - this.selectedMarker.lat) * 0.55;
    const pressureHpa = clamp(safeNum(f.pressureHpa, 1014) + Math.sin(lon * 0.17 + lat * 0.14 - tShift) * 5.8, 950, 1048);

    return {
      vx: Math.sin(rad) * spd,
      vy: -Math.cos(rad) * spd,
      speedKmh: spd,
      dirDeg: Math.round(dirDeg),
      wind10Kmh: safeNum(f.windKmh, 16),
      wind10DirDeg: safeNum(f.windDirDeg, 225),
      wind850Kmh: safeNum(f.wind850Kmh, 34),
      wind500Kmh: safeNum(f.wind500Kmh, 62),
      windGustKmh: safeNum(f.windKmh, 16) * 1.45,
      tempC,
      precipMm: clamp(safeNum(f.precipMm, 0), 0, 20),
      snowCm: clamp(safeNum(f.snowDepthCm, 0), 0, 120),
      pressureHpa,
      cape: 15,
      freezingLevelM: Math.round(clamp(Math.max(0, tempC) * 155 + 250, 0, 4800)),
      elevationM: 200
    };
  }

  _drawMarchingSquaresIsobars(sCtx) {
    this.pressureCenters = [];
    if (!this.showIsobars || this.width < 100 || this.height < 100) return;

    const cols = 30;
    const rows = 22;
    const pGrid = [];
    let minP = Infinity;
    let maxP = -Infinity;

    for (let r = 0; r < rows; r++) {
      const y = (r / (rows - 1)) * this.height;
      const rowArr = [];
      for (let c = 0; c < cols; c++) {
        const x = (c / (cols - 1)) * this.width;
        const { lat, lon } = this.screenToLatLon(x, y);
        const s = this._sampleFieldAt(lat, lon);
        const p = clamp(s.pressureHpa, 940, 1055);
        rowArr.push({ x, y, p });
        if (p < minP) minP = p;
        if (p > maxP) maxP = p;
      }
      pGrid.push(rowArr);
    }

    const span = maxP - minP;
    const interval = span <= 14 ? 2 : 4;
    const firstLevel = Math.ceil(minP / interval) * interval;
    const lastLevel = Math.floor(maxP / interval) * interval;

    sCtx.save();
    sCtx.lineWidth = 1.25;
    sCtx.font = '600 10px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';

    for (let lvl = firstLevel; lvl <= lastLevel; lvl += interval) {
      const isMajor = lvl % 8 === 0 || lvl === 1012 || lvl === 1016;
      sCtx.strokeStyle = isMajor ? 'rgba(226, 232, 240, 0.48)' : 'rgba(203, 213, 225, 0.28)';
      sCtx.lineWidth = isMajor ? 1.55 : 1.05;

      const labelCandidates = [];
      sCtx.beginPath();

      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const tl = pGrid[r][c];
          const tr = pGrid[r][c + 1];
          const br = pGrid[r + 1][c + 1];
          const bl = pGrid[r + 1][c];

          let code = 0;
          if (tl.p >= lvl) code |= 8;
          if (tr.p >= lvl) code |= 4;
          if (br.p >= lvl) code |= 2;
          if (bl.p >= lvl) code |= 1;

          const segs = MS_EDGE_TABLE[code];
          if (!segs || !segs.length) continue;

          const interpEdge = (edge) => {
            if (edge === 0) {
              const t = clamp((lvl - tl.p) / (tr.p - tl.p || 1e-6), 0, 1);
              return { x: tl.x + (tr.x - tl.x) * t, y: tl.y };
            }
            if (edge === 1) {
              const t = clamp((lvl - tr.p) / (br.p - tr.p || 1e-6), 0, 1);
              return { x: tr.x, y: tr.y + (br.y - tr.y) * t };
            }
            if (edge === 2) {
              const t = clamp((lvl - bl.p) / (br.p - bl.p || 1e-6), 0, 1);
              return { x: bl.x + (br.x - bl.x) * t, y: bl.y };
            }
            const t = clamp((lvl - tl.p) / (bl.p - tl.p || 1e-6), 0, 1);
            return { x: tl.x, y: tl.y + (bl.y - tl.y) * t };
          };

          segs.forEach(([e1, e2]) => {
            const p1 = interpEdge(e1);
            const p2 = interpEdge(e2);
            sCtx.moveTo(p1.x, p1.y);
            sCtx.lineTo(p2.x, p2.y);
            if ((r + c) % 9 === 0) {
              labelCandidates.push({ x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 });
            }
          });
        }
      }
      sCtx.stroke();

      // Label at most 2 well-spaced points per isobar contour
      let placed = 0;
      let lastLblPt = null;
      for (const pt of labelCandidates) {
        if (pt.x < 45 || pt.x > this.width - 55 || pt.y < 30 || pt.y > this.height - 45) continue;
        if (lastLblPt && Math.hypot(pt.x - lastLblPt.x, pt.y - lastLblPt.y) < 220) continue;
        const txt = `${lvl}`;
        const tw = sCtx.measureText(txt).width + 8;
        sCtx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        sCtx.fillRect(pt.x - tw / 2, pt.y - 7, tw, 14);
        sCtx.fillStyle = 'rgba(226, 232, 240, 0.88)';
        sCtx.textAlign = 'center';
        sCtx.fillText(txt, pt.x, pt.y + 3);
        lastLblPt = pt;
        placed++;
        if (placed >= 2) break;
      }
    }
    sCtx.restore();

    // Detect synoptic low (A) / high (Y) pressure centers ONLY at broad synoptic zoom (<= 6)
    // and ONLY when genuine pressure amplitude across surrounding cells is >= 4 hPa.
    if (this.zoom > 6 || (maxP - minP) < 4) {
      return;
    }

    const localMins = [];
    const localMaxs = [];
    for (let r = 2; r < rows - 2; r++) {
      for (let c = 2; c < cols - 2; c++) {
        const cur = pGrid[r][c];
        let isMin = true;
        let isMax = true;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nb = pGrid[r + dr][c + dc].p;
            if (cur.p > nb) isMin = false;
            if (cur.p < nb) isMax = false;
          }
        }
        if (isMin && (maxP - cur.p) >= 4) localMins.push(cur);
        if (isMax && (cur.p - minP) >= 4) localMaxs.push(cur);
      }
    }

    if (localMins.length === 0 && (maxP - minP) >= 4) {
      let minCell = null;
      for (let r = 2; r < rows - 2; r++) {
        for (let c = 2; c < cols - 2; c++) {
          if (!minCell || pGrid[r][c].p < minCell.p) minCell = pGrid[r][c];
        }
      }
      if (minCell && (maxP - minCell.p) >= 4) localMins.push(minCell);
    }
    if (localMaxs.length === 0 && (maxP - minP) >= 4) {
      let maxCell = null;
      for (let r = 2; r < rows - 2; r++) {
        for (let c = 2; c < cols - 2; c++) {
          if (!maxCell || pGrid[r][c].p > maxCell.p) maxCell = pGrid[r][c];
        }
      }
      if (maxCell && (maxCell.p - minP) >= 4) localMaxs.push(maxCell);
    }

    const pushUniqueCenter = (type, candidates) => {
      for (const cand of candidates) {
        if (this.pressureCenters.some((pc) => Math.hypot(pc.x - cand.x, pc.y - cand.y) < 110)) continue;
        this.pressureCenters.push({ type, x: cand.x, y: cand.y, p: Math.round(cand.p) });
        if (this.pressureCenters.filter((pc) => pc.type === type).length >= 2) break;
      }
    };
    localMins.sort((a, b) => a.p - b.p);
    localMaxs.sort((a, b) => b.p - a.p);
    pushUniqueCenter('A', localMins);
    pushUniqueCenter('Y', localMaxs);
  }

  _rebuildScalarCache() {
    this.scalarDirty = false;
    const sCtx = this.scalarCtx;
    sCtx.clearRect(0, 0, this.width, this.height);

    const drawScalarField =
      this.activeLayer === 'temp' ||
      this.activeLayer === 'snow' ||
      (this.activeLayer === 'radar' && safeNum(this.weatherField.hourOffset, 0) > 0);

    if (drawScalarField) {
      const step = 16;
      for (let x = 0; x < this.width; x += step) {
        for (let y = 0; y < this.height; y += step) {
          const { lat, lon } = this.screenToLatLon(x + step * 0.5, y + step * 0.5);
          const s = this._sampleFieldAt(lat, lon);
          let color = null;

          if (this.activeLayer === 'temp') {
            const t = s.tempC;
            if (t <= -10) color = 'rgba(79, 70, 229, 0.44)';
            else if (t <= -3) color = 'rgba(37, 99, 235, 0.38)';
            else if (t <= 3) color = 'rgba(56, 189, 248, 0.34)';
            else if (t <= 10) color = 'rgba(16, 185, 129, 0.28)';
            else if (t <= 18) color = 'rgba(250, 204, 21, 0.30)';
            else if (t <= 26) color = 'rgba(249, 115, 22, 0.34)';
            else color = 'rgba(239, 68, 68, 0.40)';
          } else if (this.activeLayer === 'radar') {
            // Forecast NWP precipitation overlay for future timeline hours (+1s..+48s)
            if (s.precipMm >= 0.08) {
              const a = clamp(0.22 + s.precipMm * 0.08, 0.22, 0.68);
              if (s.precipMm >= 6) color = `rgba(217, 70, 239, ${a.toFixed(2)})`;
              else if (s.precipMm >= 2.5) color = `rgba(249, 115, 22, ${a.toFixed(2)})`;
              else if (s.tempC <= 1.2) color = `rgba(125, 211, 252, ${a.toFixed(2)})`;
              else color = `rgba(52, 211, 153, ${a.toFixed(2)})`;
            }
          } else if (this.activeLayer === 'snow') {
            if (s.snowCm >= 0.3) {
              const a = clamp(0.18 + s.snowCm * 0.015, 0.18, 0.72);
              color = s.snowCm >= 25
                ? `rgba(186, 230, 253, ${a.toFixed(2)})`
                : `rgba(224, 242, 254, ${a.toFixed(2)})`;
            }
          }

          if (color) {
            sCtx.fillStyle = color;
            sCtx.fillRect(x, y, step + 1, step + 1);
          }
        }
      }

      // Draw sampled station temp pills when on Temperature layer
      if (this.activeLayer === 'temp' && this.gridData?.cells) {
        const hIdx = clamp(this.gridData.nowIdx + Math.round(safeNum(this.weatherField.hourOffset, 0)), 0, this.gridData.times.length - 1);
        sCtx.save();
        sCtx.font = '700 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
        sCtx.textAlign = 'center';
        this.gridData.cells.forEach((cell, idx) => {
          if (idx % 2 !== 0) return;
          const pt = this.latLonToScreen(cell.lat, cell.lon);
          if (pt.x < 30 || pt.x > this.width - 30 || pt.y < 30 || pt.y > this.height - 30) return;
          const val = Math.round(safeNum(cell.hourly.temperature_2m?.[hIdx], 0));
          sCtx.fillStyle = 'rgba(15, 23, 42, 0.72)';
          sCtx.beginPath();
          sCtx.roundRect ? sCtx.roundRect(pt.x - 16, pt.y - 9, 32, 18, 6) : sCtx.fillRect(pt.x - 16, pt.y - 9, 32, 18);
          sCtx.fill();
          sCtx.fillStyle = val <= 0 ? '#7dd3fc' : val >= 20 ? '#fbbf24' : '#f8fafc';
          sCtx.fillText(`${val}°`, pt.x, pt.y + 4);
        });
        sCtx.restore();
      }
    }

    this._drawMarchingSquaresIsobars(sCtx);
  }

  _drawFallbackBasemap(ctx) {
    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
    ctx.lineWidth = 0.7;
    for (let lon = -180; lon <= 180; lon += 5) {
      const p1 = this.latLonToScreen(75, lon);
      if (p1.x >= -10 && p1.x <= this.width + 10) {
        ctx.beginPath();
        ctx.moveTo(p1.x, 0);
        ctx.lineTo(p1.x, this.height);
        ctx.stroke();
      }
    }
    for (let lat = -60; lat <= 75; lat += 5) {
      const p1 = this.latLonToScreen(lat, -179);
      if (p1.y >= -10 && p1.y <= this.height + 10) {
        ctx.beginPath();
        ctx.moveTo(0, p1.y);
        ctx.lineTo(this.width, p1.y);
        ctx.stroke();
      }
    }
    PRESET_LOCATIONS.forEach((c) => {
      const pt = this.latLonToScreen(c.latitude, c.longitude);
      if (pt.x > 12 && pt.x < this.width - 30 && pt.y > 12 && pt.y < this.height - 12) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.8)';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
        ctx.font = '600 10.5px sans-serif';
        ctx.fillText(c.name, pt.x + 6, pt.y + 3);
      }
    });
    ctx.restore();
  }

  _drawWindStreamlines(ctx, dt) {
    if (!this.paused) {
      const tCtx = this.trailCtx;
      tCtx.globalCompositeOperation = 'destination-out';
      tCtx.fillStyle = 'rgba(0, 0, 0, 0.065)';
      tCtx.fillRect(0, 0, this.width, this.height);
      tCtx.globalCompositeOperation = 'source-over';

      const isWindLayer = this.activeLayer === 'wind';
      const baseScale = clamp(this.zoom * 0.38, 1.0, 3.8);
      const levelDamp = this.windLevel === '500hPa' ? 0.42 : this.windLevel === '850hPa' ? 0.65 : 1.0;

      tCtx.lineCap = 'round';
      tCtx.lineWidth = isWindLayer ? 1.85 : 1.15;

      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        p.age++;
        if (p.age > p.maxAge || p.x < 0 || p.x > this.width || p.y < 0 || p.y > this.height) {
          p.x = Math.random() * this.width;
          p.y = Math.random() * this.height;
          p.age = 0;
          continue;
        }

        const { lat, lon } = this.screenToLatLon(p.x, p.y);
        const s1 = this._sampleFieldAt(lat, lon);
        if (!Number.isFinite(s1.vx) || !Number.isFinite(s1.vy) || s1.speedKmh < 0.8) {
          p.age = p.maxAge;
          continue;
        }

        // Clamp step displacement cleanly so no artificial straight streaks ever occur
        const stepDx = clamp(s1.vx * dt * baseScale * levelDamp, -14, 14);
        const stepDy = clamp(s1.vy * dt * baseScale * levelDamp, -14, 14);
        const nx = p.x + stepDx;
        const ny = p.y + stepDy;

        // Luminous Turquoise -> Emerald -> Gold -> Coral ramp
        let stroke = 'rgba(45, 212, 191, 0.78)';
        if (!isWindLayer) {
          stroke = 'rgba(103, 232, 249, 0.34)';
        } else if (this.windLevel === '500hPa') {
          if (s1.speedKmh > 120) stroke = 'rgba(244, 63, 94, 0.94)';
          else if (s1.speedKmh > 85) stroke = 'rgba(250, 204, 21, 0.90)';
          else if (s1.speedKmh > 55) stroke = 'rgba(52, 211, 153, 0.86)';
          else stroke = 'rgba(45, 212, 191, 0.80)';
        } else if (this.windLevel === '850hPa') {
          if (s1.speedKmh > 80) stroke = 'rgba(244, 63, 94, 0.92)';
          else if (s1.speedKmh > 55) stroke = 'rgba(250, 204, 21, 0.88)';
          else if (s1.speedKmh > 35) stroke = 'rgba(52, 211, 153, 0.84)';
          else stroke = 'rgba(45, 212, 191, 0.78)';
        } else {
          if (s1.speedKmh > 45) stroke = 'rgba(244, 63, 94, 0.90)';
          else if (s1.speedKmh > 28) stroke = 'rgba(250, 204, 21, 0.88)';
          else if (s1.speedKmh > 16) stroke = 'rgba(52, 211, 153, 0.82)';
        }

        tCtx.strokeStyle = stroke;
        tCtx.beginPath();
        tCtx.moveTo(p.x, p.y);
        tCtx.lineTo(nx, ny);
        tCtx.stroke();

        p.x = nx;
        p.y = ny;
      }
    }

    ctx.save();
    if (this.width >= 768) {
      ctx.shadowBlur = 7;
      ctx.shadowColor = 'rgba(45, 212, 191, 0.38)';
    }
    ctx.drawImage(this.trailCanvas, 0, 0);
    ctx.restore();
  }

  _drawOverlaysAndMarkers(ctx) {
    // Route preview polyline on live radar if route waypoints or geometry present
    if (this.routeStart && this.routeEnd) {
      ctx.save();
      const poly = this.routeGeometry.length > 2 ? this.routeGeometry : [this.routeStart, this.routeEnd];
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.88)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      poly.forEach((pt, idx) => {
        const sp = this.latLonToScreen(pt.lat, pt.lon);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();

      const p1 = this.latLonToScreen(this.routeStart.lat, this.routeStart.lon);
      const p2 = this.latLonToScreen(this.routeEnd.lat, this.routeEnd.lon);
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(p1.x, p1.y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f43f5e';
      ctx.beginPath();
      ctx.arc(p2.x, p2.y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Selected main location pulse ring
    const m = this.latLonToScreen(this.selectedMarker.lat, this.selectedMarker.lon);
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.92)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(m.x, m.y, 11, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(m.x, m.y, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(this.selectedMarker.name, m.x + 14, m.y + 4);
    ctx.restore();

    // Clicked point inspection marker
    if (this.inspectedPoint) {
      const ip = this.latLonToScreen(this.inspectedPoint.lat, this.inspectedPoint.lon);
      ctx.save();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ip.x, ip.y, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(ip.x, ip.y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Synoptic A (Low) / Y (High) Frosted Apple Liquid Glass Capsules
    if (this.showIsobars && this.pressureCenters.length > 0) {
      ctx.save();
      this.pressureCenters.forEach((pc) => {
        const isLow = pc.type === 'A';
        const pillW = 82;
        const pillH = 26;
        const px = clamp(pc.x - pillW / 2, 10, this.width - pillW - 10);
        const py = clamp(pc.y - pillH / 2, 10, this.height - pillH - 10);

        // Frosted glass pill container
        ctx.save();
        ctx.shadowBlur = 14;
        ctx.shadowColor = isLow ? 'rgba(244, 63, 94, 0.35)' : 'rgba(56, 189, 248, 0.35)';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(px, py, pillW, pillH, 13);
        else ctx.rect(px, py, pillW, pillH);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(px, py, pillW, pillH, 13);
        else ctx.rect(px, py, pillW, pillH);
        ctx.stroke();

        // Colored A/Y orb inside left of pill
        const orbX = px + 13;
        const orbY = py + pillH / 2;
        ctx.fillStyle = isLow ? '#f43f5e' : '#38bdf8';
        ctx.beginPath();
        ctx.arc(orbX, orbY, 8.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(pc.type, orbX, orbY + 0.5);

        // Crisp pressure readout inside right of pill
        ctx.textAlign = 'left';
        ctx.fillStyle = isLow ? '#fecdd3' : '#e0f2fe';
        ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(`${pc.p} hPa`, px + 26, orbY + 0.5);
      });
      ctx.restore();
    }

    // Subtle crosshair on mouse hover
    if (this.hoverPos) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(this.hoverPos.x, this.hoverPos.y, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  start() {
    if (this.rafId || document.hidden || !this.inViewport || !this.tabActive) return;
    const loop = (ts) => {
      if (document.hidden || !this.inViewport || !this.tabActive) {
        this.rafId = null;
        return;
      }
      const dt = this.lastTs ? Math.min(0.05, (ts - this.lastTs) / 1000) : 0.016;
      this.lastTs = ts;

      this.ctx.clearRect(0, 0, this.width, this.height);
      if (!this.map || this.tileFallbackActive || !navigator.onLine) {
        this._drawFallbackBasemap(this.ctx);
      }

      if (this.scalarDirty) this._rebuildScalarCache();
      this.ctx.drawImage(this.scalarCanvas, 0, 0);
      this._drawWindStreamlines(this.ctx, dt);
      this._drawOverlaysAndMarkers(this.ctx);

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this._io) this._io.disconnect();
    document.removeEventListener('visibilitychange', this._onVisChange);
    window.removeEventListener('offline', this._onOffline);
    clearTimeout(this.gridFetchTimer);
    window.removeEventListener('resize', this._onResize);
  }
}

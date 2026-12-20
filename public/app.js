(() => {
  'use strict';

  // --- State ---
  const state = {
    user: null,
    authMode: 'login', // 'login' | 'setup'
    farms: [],
    currentFarm: null,
    settings: {
      units: 'both',
      base_layer: 'google_sat',
      native_zoom_cap: 'auto',
      mapbox_token: '',
      google_key: '',
      custom_xyz_url: '',
      custom_farm_types: '',
      custom_building_types: '',
      custom_silo_types: '',
      custom_field_types: '',
      custom_zone_types: '',
      custom_hazard_types: '',
      custom_pin_types: '',
      custom_heat_sources: '',
    },
    activeDrawMode: null,
    editMode: false,
    selectedItem: null, // { kind: 'zone' | 'feature', id }
    layerVisibility: {
      labels: true,
      buildings: true,
      silos: true,
      fields: true,
      boundaries: true,
      measures: true,
      hazards: true,
      pins: true,
      hydro: false,
      topo: false,
    },
  };

  // --- Map & LayerGroups ---
  let map;
  let baseTileLayer = null;
  let labelsTileLayer = null;
  let hydroTileLayer = null;
  let topoTileLayer = null;

  const zoneLayerGroups = new Map(); // zoneId -> L.LayerGroup
  const buildingsGroup = L.layerGroup();
  const silosGroup = L.layerGroup();
  const fieldsGroup = L.layerGroup();
  const boundariesGroup = L.layerGroup();
  const measuresGroup = L.layerGroup();
  const hazardsGroup = L.layerGroup();
  const pinsGroup = L.layerGroup();
  const layerIndex = new Map(); // "zone:<id>" | "feature:<id>" -> L.Layer

  // --- Custom Dropdown Categories ---
  const DEFAULT_LISTS = {
    farm_type: ['Row Crop', 'Dairy', 'Poultry', 'Livestock / Ranch', 'Orchard / Vineyard', 'Greenhouse / Nursery', 'Timber / Forestry', 'Mixed / Other'],
    building: ['Barn', 'Poultry Barn', 'Machine Shed', 'Silo / Grain Bin', 'Farmhouse', 'Milking Parlor', 'Poultry House', 'Greenhouse', 'Storage / Warehouse', 'Other'],
    heat_source: [
      'None / Unheated',
      'Natural Gas / Propane Forced Air',
      'Radiant Tube Heaters',
      'Electric Baseboard / Forced Air',
      'Hydronic / Hot Water Boiler',
      'Wood / Biomass Stove or Boiler',
      'Oil / Kerosene Furnace',
      'Waste Oil Heater',
      'Heat Pump / Geothermal',
      'Other',
    ],
    silo: ['Grain Bin', 'Tower Silo', 'Bunker / Trench', 'Feed Tank', 'Liquid / Slurry Tank', 'Other'],
    field: ['Corn', 'Soybeans', 'Wheat', 'Hay / Alfalfa', 'Pasture', 'Orchard', 'Vineyard', 'Vegetable', 'Fallow', 'Other'],
    zone: ['Primary Coverage', 'High Risk / Flood', 'Wildfire Buffer', 'Exclusion / Uninsured', 'Chemical / Drift Buffer', 'Custom'],
    hazard: ['Fuel / Propane Tank', 'Grain Dryer', 'Chemical / Fertilizer Storage', 'Fire Pond / Hydrant', 'Electrical Panel / Generator', 'Other'],
    pin: [
      'Fire Hydrant',
      'Dry Hydrant / Draft Point',
      'Fire Pond / Cistern',
      'Sprinkler / Standpipe Valve',
      'Main Gate / Access',
      'Secondary / Field Gate',
      'Bridge / Culvert (Weight Limit)',
      'Scale / Weigh Station',
      'Main Electrical Shutoff',
      'Backup Generator',
      'Gas / Propane Shutoff',
      'Solar Array / Inverter',
      'Wind Turbine / Tower',
      'Well / Irrigation Pump',
      'Manure Lagoon / Pit',
      'Septic / Drain Field',
      'Feedlot / Livestock Pen',
      'Loading Dock / Chute',
      'Weather Station / Sensor',
      'Other',
    ],
  };

  const PIN_META = {
    'Fire Hydrant': { icon: '🚒', color: '#ef4444' },
    'Dry Hydrant / Draft Point': { icon: '💧', color: '#f87171' },
    'Fire Pond / Cistern': { icon: '🌊', color: '#06b6d4' },
    'Sprinkler / Standpipe Valve': { icon: '🚿', color: '#38bdf8' },
    'Main Gate / Access': { icon: '🚧', color: '#eab308' },
    'Secondary / Field Gate': { icon: '🚪', color: '#facc15' },
    'Bridge / Culvert (Weight Limit)': { icon: '🌉', color: '#f59e0b' },
    'Scale / Weigh Station': { icon: '⚖️', color: '#a3e635' },
    'Main Electrical Shutoff': { icon: '⚡', color: '#fbbf24' },
    'Backup Generator': { icon: '🔌', color: '#fb923c' },
    'Gas / Propane Shutoff': { icon: '🔥', color: '#f97316' },
    'Solar Array / Inverter': { icon: '☀️', color: '#fde047' },
    'Wind Turbine / Tower': { icon: '🌬️', color: '#94a3b8' },
    'Well / Irrigation Pump': { icon: '🚰', color: '#3b82f6' },
    'Manure Lagoon / Pit': { icon: '🟤', color: '#a16207' },
    'Septic / Drain Field': { icon: '♻️', color: '#84cc16' },
    'Feedlot / Livestock Pen': { icon: '🐄', color: '#d97706' },
    'Loading Dock / Chute': { icon: '📦', color: '#64748b' },
    'Weather Station / Sensor': { icon: '🌡️', color: '#38bdf8' },
  };

  const RISK_CHECKS = [
    { id: 'lightning', label: 'Lightning Protection Installed' },
    { id: 'alarms', label: 'Smoke / Heat / Fire Alarms' },
    { id: 'sprinkler', label: 'Sprinklers / Suppression System' },
    { id: 'elec_ok', label: 'Electrical Up-to-Date / No Hazards' },
    { id: 'clear_50', label: '50 ft Clearance from Combustibles' },
    { id: 'fuel_diked', label: 'Fuel / Propane Containment' },
  ];

  function computeRiskGrade(checks) {
    const n = Array.isArray(checks) ? checks.length : 0;
    const grade = n >= 5 ? 'A' : n >= 4 ? 'B' : n >= 3 ? 'C' : n >= 2 ? 'D' : 'F';
    return `${n}/${RISK_CHECKS.length} (Grade ${grade})`;
  }

  function getNearestFireWater(feature) {
    const waterTypes = new Set([
      'Fire Hydrant',
      'Dry Hydrant / Draft Point',
      'Fire Pond / Cistern',
      'Sprinkler / Standpipe Valve',
      'Water Source',
      'Fire Pond / Hydrant',
    ]);
    const candidates = (state.currentFarm?.features || []).filter(
      (x) => (x.feature_type === 'pin' || x.feature_type === 'hazard') && waterTypes.has(x.subtype)
    );
    if (candidates.length === 0 || !feature?.geojson) return null;
    try {
      const center = turf.centroid(feature.geojson);
      let best = null;
      for (const c of candidates) {
        if (!c.geojson) continue;
        const distM = turf.distance(center, c.geojson, { units: 'kilometers' }) * 1000;
        if (!best || distM < best.distance_m) {
          best = { pin: c, distance_m: distM };
        }
      }
      return best;
    } catch {
      return null;
    }
  }

  const LIST_SETTING_KEYS = {
    farm_type: 'custom_farm_types',
    building: 'custom_building_types',
    silo: 'custom_silo_types',
    field: 'custom_field_types',
    zone: 'custom_zone_types',
    hazard: 'custom_hazard_types',
    pin: 'custom_pin_types',
    heat_source: 'custom_heat_sources',
  };

  function getCustomItems(listKey) {
    const settingKey = LIST_SETTING_KEYS[listKey];
    const raw = (settingKey && state.settings[settingKey]) || '';
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }

  function getListOptions(listKey, extraCurrent = '') {
    const base = DEFAULT_LISTS[listKey] || [];
    const custom = getCustomItems(listKey);
    const merged = [...base];
    for (const c of custom) {
      if (!merged.includes(c)) merged.push(c);
    }
    if (extraCurrent && !merged.includes(extraCurrent)) {
      merged.push(extraCurrent);
    }
    return merged;
  }

  async function addCustomListOption(listKey, newVal) {
    const clean = (newVal || '').trim().replace(/,/g, '');
    if (!clean) return null;
    const settingKey = LIST_SETTING_KEYS[listKey];
    if (!settingKey) return clean;
    const custom = getCustomItems(listKey);
    if (!custom.includes(clean) && !(DEFAULT_LISTS[listKey] || []).includes(clean)) {
      custom.push(clean);
      const joined = custom.join(', ');
      state.settings[settingKey] = joined;
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ [settingKey]: joined }),
      });
    }
    return clean;
  }

  function renderSelectOptionsHtml(listKey, selectedVal) {
    const opts = getListOptions(listKey, selectedVal);
    return (
      opts.map((o) => `<option value="${escapeAttr(o)}" ${selectedVal === o ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('') +
      `<option value="__add_custom__">+ Add Custom...</option>`
    );
  }

  function populateSelectElement(selectEl, listKey, selectedVal) {
    if (!selectEl) return;
    const val = selectedVal || selectEl.value || (DEFAULT_LISTS[listKey] && DEFAULT_LISTS[listKey][0]) || '';
    selectEl.innerHTML = renderSelectOptionsHtml(listKey, val);
    selectEl.dataset.prevValue = val;
  }

  function attachCustomSelectHandler(selectEl, listKey, onChangeCb = null) {
    if (!selectEl) return;
    selectEl.onchange = async () => {
      if (selectEl.value !== '__add_custom__') {
        selectEl.dataset.prevValue = selectEl.value;
        if (onChangeCb) onChangeCb(selectEl.value);
        return;
      }
      const label = prompt('Enter new custom type name:');
      if (!label || !label.trim()) {
        selectEl.value = selectEl.dataset.prevValue || '';
        return;
      }
      const added = await addCustomListOption(listKey, label);
      populateSelectElement(selectEl, listKey, added);
      selectEl.value = added;
      selectEl.dataset.prevValue = added;
      if (onChangeCb) onChangeCb(added);
    };
  }

  // --- Helpers: Units & Formatting ---
  function formatArea(sqm, forceSmallUnits = false) {
    const m2 = Number(sqm) || 0;
    const acres = m2 / 4046.8564224;
    const sqft = m2 * 10.763910417;
    const ha = m2 / 10000;

    const imp =
      !forceSmallUnits && acres >= 0.25
        ? `${acres.toFixed(2)} ac`
        : `${Math.round(sqft).toLocaleString()} sq ft`;
    const met =
      !forceSmallUnits && ha >= 0.5
        ? `${ha.toFixed(2)} ha`
        : `${Math.round(m2).toLocaleString()} m²`;

    if (state.settings.units === 'imperial') return imp;
    if (state.settings.units === 'metric') return met;
    return `${imp} (${met})`;
  }

  function formatLength(meters) {
    const m = Number(meters) || 0;
    const ft = m * 3.280839895;
    const imp = `${Math.round(ft).toLocaleString()} ft`;
    const met = `${Math.round(m).toLocaleString()} m`;
    if (state.settings.units === 'imperial') return imp;
    if (state.settings.units === 'metric') return met;
    return `${imp} (${met})`;
  }

  function formatCurrency(val) {
    const n = Number(val) || 0;
    return '$' + Math.round(n).toLocaleString();
  }

  function computeGeoMetrics(geojsonFeature) {
    try {
      const geomType = geojsonFeature?.geometry?.type;
      if (geomType === 'LineString' || geomType === 'MultiLineString') {
        const perimeter_m = turf.length(geojsonFeature, { units: 'kilometers' }) * 1000;
        return { area_sqm: 0, perimeter_m };
      }
      const area_sqm = turf.area(geojsonFeature);
      const line = turf.polygonToLine(geojsonFeature);
      const perimeter_m = turf.length(line, { units: 'kilometers' }) * 1000;
      return { area_sqm, perimeter_m };
    } catch {
      return { area_sqm: 0, perimeter_m: 0 };
    }
  }

  // --- API Client ---
  const API_BASE = window.location.pathname.replace(/\/+$/, '');

  async function api(url, options = {}) {
    const fullUrl = url.startsWith('/api/') ? `${API_BASE}${url}` : url;
    const res = await fetch(fullUrl, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      ...options,
    });
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showAuthOverlay('login');
      throw new Error('Authentication required');
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || 'Request failed');
    }
    return res.json();
  }

  // --- Map Initialization & Base Imagery ---
  function initMap() {
    map = L.map('map', {
      center: [42.0205, -93.7445],
      zoom: 16,
      maxZoom: 22,
      zoomControl: true,
      preferCanvas: true,
    });

    buildingsGroup.addTo(map);
    silosGroup.addTo(map);
    fieldsGroup.addTo(map);
    boundariesGroup.addTo(map);
    measuresGroup.addTo(map);
    hazardsGroup.addTo(map);
    pinsGroup.addTo(map);

    map.on('mousemove', (e) => {
      document.getElementById('hud-coords').textContent =
        `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
    });

    map.on('zoomend', () => {
      document.getElementById('hud-zoom').textContent = `Zoom: ${map.getZoom()}`;
    });

    // Geoman Draw Events
    map.on('pm:create', handleShapeCreated);
    map.on('pm:drawstart', ({ workingLayer, shape }) => {
      const liveEl = document.getElementById('live-measure');
      liveEl.classList.remove('hidden');
      if (shape === 'Circle') {
        liveEl.textContent = 'Click center of silo and drag to outer edge...';
        workingLayer.on('pm:centerplaced', () => updateLiveCircleMeasure(workingLayer));
        map.on('mousemove', () => {
          if (state.activeDrawMode === 'silo') updateLiveCircleMeasure(workingLayer);
        });
      } else if (shape === 'Line') {
        liveEl.textContent = 'Click start point, then click end point (double-click to finish)...';
        workingLayer.on('pm:vertexadded', () => updateLiveLineMeasure(workingLayer));
        workingLayer.on('pm:snapdrag', () => updateLiveLineMeasure(workingLayer));
      } else if (shape === 'Marker') {
        liveEl.textContent = 'Click on the map to place marker...';
      } else {
        liveEl.textContent = 'Click points on map to draw polygon...';
        workingLayer.on('pm:vertexadded', () => updateLiveMeasure(workingLayer));
        workingLayer.on('pm:snapdrag', () => updateLiveMeasure(workingLayer));
      }
    });
    map.on('pm:drawend', () => {
      document.getElementById('live-measure').classList.add('hidden');
      clearDrawButtons();
    });

    setBaseLayer(state.settings.base_layer);
    setLabelsLayer(state.layerVisibility.labels);
  }

  function updateLiveMeasure(workingLayer) {
    const latlngs = workingLayer.getLatLngs();
    if (!latlngs || latlngs.length < 3) return;
    const ring = latlngs.map((ll) => [ll.lng, ll.lat]);
    ring.push(ring[0]);
    const poly = turf.polygon([ring]);
    const { area_sqm, perimeter_m } = computeGeoMetrics(poly);
    const liveEl = document.getElementById('live-measure');
    const isBldg = state.activeDrawMode === 'building';
    liveEl.textContent = `Area: ${formatArea(area_sqm, isBldg)} | Perimeter: ${formatLength(perimeter_m)}`;
  }

  function updateLiveCircleMeasure(workingLayer) {
    if (!workingLayer || !workingLayer.getRadius) return;
    const r = workingLayer.getRadius();
    if (!r || r <= 0) return;
    const area_sqm = Math.PI * r * r;
    const diam_m = r * 2;
    const liveEl = document.getElementById('live-measure');
    liveEl.textContent = `Diameter: ${formatLength(diam_m)} | Footprint: ${formatArea(area_sqm, true)}`;
  }

  function updateLiveLineMeasure(workingLayer) {
    const latlngs = workingLayer.getLatLngs();
    if (!latlngs || latlngs.length < 2) return;
    const line = turf.lineString(latlngs.map((ll) => [ll.lng, ll.lat]));
    const { perimeter_m } = computeGeoMetrics(line);
    const liveEl = document.getElementById('live-measure');
    liveEl.textContent = `Distance: ${formatLength(perimeter_m)}`;
  }

  function setBaseLayer(key) {
    if (baseTileLayer) {
      map.removeLayer(baseTileLayer);
    }
    const labelMap = {
      google_sat: 'Google Satellite',
      bing_aerial: 'Bing Aerial',
      esri_imagery: 'Esri World Imagery',
      esri_clarity: 'Esri World Clarity',
      usgs_naip: 'USGS Imagery / NAIP',
      osm: 'OpenStreetMap',
      mapbox_sat: 'Mapbox Satellite',
      custom_xyz: 'Custom XYZ Imagery',
    };

    let url = 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}';
    let maxNativeZoom = 20;
    let attribution = '© Google';
    let isBing = false;

    if (key === 'esri_imagery') {
      url =
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
      maxNativeZoom = 19;
      attribution = 'Tiles © Esri';
    } else if (key === 'esri_clarity') {
      url =
        'https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
      maxNativeZoom = 19;
      attribution = 'Tiles © Esri';
    } else if (key === 'bing_aerial') {
      isBing = true;
      maxNativeZoom = 19;
      attribution = '© Microsoft Bing';
    } else if (key === 'usgs_naip') {
      url =
        'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
      maxNativeZoom = 18;
      attribution = 'Imagery © USGS';
    } else if (key === 'osm') {
      url = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
      maxNativeZoom = 19;
      attribution = '© OpenStreetMap';
    } else if (key === 'mapbox_sat') {
      const token = state.settings.mapbox_token;
      if (!token) {
        alert('Please add your Mapbox Access Token in Settings first.');
        document.getElementById('base-layer-select').value = 'google_sat';
        return setBaseLayer('google_sat');
      }
      url = `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${token}`;
      maxNativeZoom = 20;
      attribution = '© Mapbox';
    } else if (key === 'google_sat') {
      url = 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}';
      maxNativeZoom = 20;
      attribution = '© Google';
    } else if (key === 'custom_xyz') {
      if (!state.settings.custom_xyz_url) {
        alert('Please enter a Custom XYZ Tile URL in Settings first.');
        document.getElementById('base-layer-select').value = 'google_sat';
        return setBaseLayer('google_sat');
      }
      url = state.settings.custom_xyz_url;
      maxNativeZoom = 20;
    }

    const cap = state.settings.native_zoom_cap;
    if (cap && cap !== 'auto') {
      maxNativeZoom = Math.min(maxNativeZoom, parseInt(cap, 10));
    }

    if (isBing) {
      const BingTileLayer = L.TileLayer.extend({
        getTileUrl: function (coords) {
          let quad = '';
          for (let i = coords.z; i > 0; i--) {
            let digit = 0;
            const mask = 1 << (i - 1);
            if ((coords.x & mask) !== 0) digit += 1;
            if ((coords.y & mask) !== 0) digit += 2;
            quad += digit;
          }
          const sub = (coords.x + coords.y) % 4;
          return `https://ecn.t${sub}.tiles.virtualearth.net/tiles/a${quad}.jpeg?g=14212`;
        },
      });
      baseTileLayer = new BingTileLayer('', {
        maxNativeZoom,
        maxZoom: 22,
        attribution,
        crossOrigin: 'anonymous',
      });
    } else {
      baseTileLayer = L.tileLayer(url, {
        maxNativeZoom,
        maxZoom: 22,
        attribution,
        crossOrigin: 'anonymous',
      });
    }

    baseTileLayer.addTo(map);
    baseTileLayer.bringToBack();
    document.getElementById('hud-imagery').textContent = `${labelMap[key] || key} (Cap: z${maxNativeZoom})`;
    state.settings.base_layer = key;
  }

  function setLabelsLayer(enabled) {
    state.layerVisibility.labels = enabled;
    if (labelsTileLayer) {
      map.removeLayer(labelsTileLayer);
      labelsTileLayer = null;
    }
    if (enabled) {
      labelsTileLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 19,
          maxZoom: 22,
          pane: 'overlayPane',
          crossOrigin: 'anonymous',
        }
      );
      labelsTileLayer.addTo(map);
    }
  }

  // --- Drawing & Shape Persistence ---
  function startDraw(mode) {
    if (!state.currentFarm) return;
    if (state.editMode) toggleEditMode(false);
    map.pm.disableDraw();
    state.activeDrawMode = mode;

    document.querySelectorAll('.draw-btn[data-draw]').forEach((b) => {
      b.classList.toggle('active', b.dataset.draw === mode);
    });
    document.getElementById('btn-cancel-draw').classList.remove('hidden');

    const colorMap = {
      building: '#3b82f6',
      silo: '#06b6d4',
      field: '#22c55e',
      zone: '#f59e0b',
      boundary: '#a855f7',
      measure: '#f43f5e',
      hazard: '#f97316',
      pin: '#eab308',
    };

    const pmShape =
      mode === 'silo'
        ? 'Circle'
        : mode === 'measure'
        ? 'Line'
        : mode === 'hazard' || mode === 'pin'
        ? 'Marker'
        : 'Polygon';

    map.pm.enableDraw(pmShape, {
      snappable: true,
      snapDistance: 15,
      templineStyle: { color: colorMap[mode], weight: mode === 'measure' ? 3 : 2, dashArray: mode === 'measure' ? [6, 4] : null },
      hintlineStyle: { color: colorMap[mode], dashArray: [5, 5] },
      pathOptions: {
        color: colorMap[mode],
        fillColor: colorMap[mode],
        fillOpacity: mode === 'boundary' ? 0.05 : mode === 'silo' ? 0.42 : 0.28,
        weight: mode === 'zone' || mode === 'boundary' || mode === 'measure' ? 3 : 2,
      },
    });
  }

  function clearDrawButtons() {
    state.activeDrawMode = null;
    document.querySelectorAll('.draw-btn[data-draw]').forEach((b) => b.classList.remove('active'));
    document.getElementById('btn-cancel-draw').classList.add('hidden');
  }

  async function handleShapeCreated(e) {
    const mode = state.activeDrawMode;
    const layer = e.layer;
    let geojson;
    if (mode === 'silo' && layer.getRadius) {
      const c = layer.getLatLng();
      const radiusM = layer.getRadius();
      geojson = turf.circle([c.lng, c.lat], radiusM / 1000, { steps: 64, units: 'kilometers' });
      geojson.properties = { is_circle: true, radius_m: radiusM, center: [c.lng, c.lat] };
    } else {
      geojson = layer.toGeoJSON();
    }
    map.removeLayer(layer); // We will re-render from DB record

    const { area_sqm, perimeter_m } = computeGeoMetrics(geojson);
    const farmId = state.currentFarm.id;

    if (mode === 'zone') {
      const idx = (state.currentFarm.zones?.length || 0) + 1;
      const palette = ['#f59e0b', '#10b981', '#ef4444', '#06b6d4', '#ec4899', '#8b5cf6'];
      const color = palette[(idx - 1) % palette.length];
      const created = await api(`/api/farms/${farmId}/zones`, {
        method: 'POST',
        body: JSON.stringify({
          name: `Underwriting Zone ${idx}`,
          zone_type: 'Primary Coverage',
          risk_tier: 'Low',
          color,
          fill_opacity: 0.22,
          visible: true,
          geojson,
          area_sqm,
          perimeter_m,
        }),
      });
      state.currentFarm.zones.push(created);
      renderFarmLayers();
      openInspector('zone', created.id);
    } else {
      const defaults = {
        building: { name: 'New Building', subtype: 'Barn', color: '#3b82f6' },
        silo: { name: 'New Silo / Grain Bin', subtype: 'Grain Bin', color: '#06b6d4', construction_type: 'Galvanized Steel' },
        field: { name: 'New Field', subtype: 'Corn', color: '#22c55e' },
        boundary: { name: 'Farm Property Border', subtype: 'Perimeter', color: '#a855f7' },
        measure: { name: `Distance (${formatLength(perimeter_m)})`, subtype: 'Structure Separation', color: '#f43f5e' },
        hazard: { name: 'Fuel / Propane Tank', subtype: 'Fuel / Propane Tank', color: '#f97316' },
        pin: { name: 'Main Gate / Access', subtype: 'Main Gate / Access', color: '#eab308' },
      };
      if (mode === 'hazard') {
        geojson.properties = { ...(geojson.properties || {}), buffer_m: 30.48 }; // 100 ft default buffer
      }
      const d = defaults[mode] || defaults.building;
      const created = await api(`/api/farms/${farmId}/features`, {
        method: 'POST',
        body: JSON.stringify({
          feature_type: mode,
          name: d.name,
          subtype: d.subtype,
          construction_type: d.construction_type || '',
          color: d.color,
          geojson,
          area_sqm,
          perimeter_m,
        }),
      });
      state.currentFarm.features.push(created);
      renderFarmLayers();
      openInspector('feature', created.id);
    }
  }

  function toggleEditMode(force) {
    state.editMode = typeof force === 'boolean' ? force : !state.editMode;
    document.getElementById('btn-edit-mode').classList.toggle('active', state.editMode);

    layerIndex.forEach((layer, key) => {
      if (!layer.pm) return;
      if (state.editMode) {
        layer.pm.enable({ allowSelfIntersection: false });
      } else {
        layer.pm.disable();
      }
    });
  }

  async function handleLayerEdited(kind, id, layer) {
    const geojson = layer.toGeoJSON();
    const { area_sqm, perimeter_m } = computeGeoMetrics(geojson);
    if (kind === 'zone') {
      const updated = await api(`/api/zones/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ geojson, area_sqm, perimeter_m }),
      });
      const idx = state.currentFarm.zones.findIndex((z) => z.id === id);
      if (idx >= 0) state.currentFarm.zones[idx] = updated;
    } else {
      const updated = await api(`/api/features/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ geojson, area_sqm, perimeter_m }),
      });
      const idx = state.currentFarm.features.findIndex((f) => f.id === id);
      if (idx >= 0) state.currentFarm.features[idx] = updated;
    }
    updateSummaryStats();
    renderLayerLists();
    if (state.selectedItem && state.selectedItem.id === id) {
      openInspector(kind, id);
    }
  }

  // --- Rendering Layers & Sidebars ---
  function clearAllFarmLayers() {
    zoneLayerGroups.forEach((grp) => map.removeLayer(grp));
    zoneLayerGroups.clear();
    buildingsGroup.clearLayers();
    silosGroup.clearLayers();
    fieldsGroup.clearLayers();
    boundariesGroup.clearLayers();
    measuresGroup.clearLayers();
    hazardsGroup.clearLayers();
    pinsGroup.clearLayers();
    layerIndex.clear();
  }

  function renderFarmLayers() {
    clearAllFarmLayers();
    if (!state.currentFarm) return;

    // 1. Render Underwriting Zones (each zone is its own identifiable layer group)
    for (const z of state.currentFarm.zones || []) {
      const grp = L.layerGroup();
      const layer = L.geoJSON(z.geojson, {
        style: {
          color: z.color,
          weight: 3,
          dashArray: '6, 4',
          fillColor: z.color,
          fillOpacity: z.fill_opacity ?? 0.22,
        },
      }).getLayers()[0];

      if (layer) {
        layer.bindTooltip(
          `<strong>${z.name}</strong><br/>${z.zone_type} (${z.risk_tier} Risk)<br/>${formatArea(z.area_sqm)}`,
          { sticky: true }
        );
        layer.on('click', () => openInspector('zone', z.id));
        layer.on('pm:edit', () => handleLayerEdited('zone', z.id, layer));
        grp.addLayer(layer);
        layerIndex.set(`zone:${z.id}`, layer);
      }

      zoneLayerGroups.set(z.id, grp);
      if (z.visible) grp.addTo(map);
    }

    // 2. Render Features (Buildings, Silos, Fields, Borders, Measurements, Hazards, Pins)
    for (const f of state.currentFarm.features || []) {
      const isBoundary = f.feature_type === 'boundary';
      const isMeasure = f.feature_type === 'measure';
      const isBldg = f.feature_type === 'building';
      const isSilo = f.feature_type === 'silo';
      const isHazard = f.feature_type === 'hazard';
      const isPin = f.feature_type === 'pin';

      let layer;
      if (isHazard || isPin) {
        const coords = f.geojson?.geometry?.coordinates || [0, 0];
        const latlng = [coords[1], coords[0]];
        if (isPin) {
          const meta = PIN_META[f.subtype] || { icon: '📍', color: f.color || '#eab308' };
          const bg = f.color && f.color !== '#eab308' ? f.color : meta.color;
          layer = L.marker(latlng, {
            icon: L.divIcon({
              className: '',
              html: `<div class="pin-badge-icon" style="background:${bg}">${meta.icon}</div>`,
              iconSize: [26, 26],
              iconAnchor: [13, 13],
            }),
          });
        } else {
          layer = L.circleMarker(latlng, {
            radius: 8,
            color: '#ffffff',
            weight: 2,
            fillColor: f.color || '#f97316',
            fillOpacity: 1,
          });
        }
        if (isHazard) {
          const bufM = Number(f.geojson?.properties?.buffer_m ?? 30.48);
          if (bufM > 0) {
            const ring = L.circle(latlng, {
              radius: bufM,
              color: f.color || '#f97316',
              weight: 2,
              dashArray: '5, 5',
              fillColor: f.color || '#f97316',
              fillOpacity: 0.14,
              interactive: false,
            });
            hazardsGroup.addLayer(ring);
          }
          const exposures = getHazardExposures(f);
          const expHtml = exposures.length
            ? `<br/><span style="color:#fdba74">⚠ ${exposures.length} structure(s) inside buffer</span>`
            : '';
          layer.bindTooltip(
            `<strong>${escapeHtml(f.name)}</strong> (${escapeHtml(f.subtype)})<br/>Buffer: ${formatLength(bufM)}${expHtml}`,
            { sticky: true }
          );
        } else {
          layer.bindTooltip(
            `<strong>${escapeHtml(f.name)}</strong> (${escapeHtml(f.subtype)})`,
            { sticky: true }
          );
        }
      } else {
        layer = L.geoJSON(f.geojson, {
          style: {
            color: f.color,
            weight: isBoundary || isMeasure ? 3 : 2,
            dashArray: isMeasure ? '6, 5' : null,
            fillColor: f.color,
            fillOpacity: isBoundary ? 0.04 : isBldg || isSilo ? 0.42 : 0.25,
          },
        }).getLayers()[0];

        if (!layer) continue;

        if (isMeasure) {
          layer.bindTooltip(
            `${escapeHtml(f.name)}<br/>${formatLength(f.perimeter_m)}`,
            { permanent: true, direction: 'center', className: 'measure-label-tooltip' }
          );
        } else {
          const valLine = f.insured_value ? `<br/>Insured: ${formatCurrency(f.insured_value)}` : '';
          const capLine = isSilo && f.capacity ? `<br/>Capacity: ${escapeHtml(f.capacity)}` : '';
          layer.bindTooltip(
            `<strong>${escapeHtml(f.name)}</strong> (${escapeHtml(f.subtype || f.feature_type)})<br/>${formatArea(f.area_sqm, isBldg || isSilo)}${capLine}${valLine}`,
            { sticky: true }
          );
        }
      }
      layer.on('click', () => openInspector('feature', f.id));
      layer.on('pm:edit', () => handleLayerEdited('feature', f.id, layer));

      if (isBldg) buildingsGroup.addLayer(layer);
      else if (isSilo) silosGroup.addLayer(layer);
      else if (f.feature_type === 'field') fieldsGroup.addLayer(layer);
      else if (isMeasure) measuresGroup.addLayer(layer);
      else if (isHazard) hazardsGroup.addLayer(layer);
      else if (isPin) pinsGroup.addLayer(layer);
      else boundariesGroup.addLayer(layer);

      layerIndex.set(`feature:${f.id}`, layer);
    }

    syncFeatureGroupVisibility();
    renderLayerLists();
    updateSummaryStats();
  }

  function getHazardExposures(hazard) {
    const coords = hazard.geojson?.geometry?.coordinates;
    const bufM = Number(hazard.geojson?.properties?.buffer_m ?? 30.48);
    if (!coords || bufM <= 0) return [];
    try {
      const bufPoly = turf.circle(coords, bufM / 1000, { steps: 32, units: 'kilometers' });
      const hits = [];
      for (const f of state.currentFarm?.features || []) {
        if (f.feature_type !== 'building' && f.feature_type !== 'silo') continue;
        if (turf.booleanIntersects(bufPoly, f.geojson)) {
          hits.push(f);
        }
      }
      return hits;
    } catch {
      return [];
    }
  }

  function setOverlayLayer(kind, enabled) {
    state.layerVisibility[kind] = enabled;
    if (kind === 'hydro') {
      if (hydroTileLayer) {
        map.removeLayer(hydroTileLayer);
        hydroTileLayer = null;
      }
      if (enabled) {
        hydroTileLayer = L.tileLayer(
          'https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/{z}/{y}/{x}',
          { maxNativeZoom: 16, maxZoom: 22, opacity: 0.65, crossOrigin: 'anonymous' }
        );
        hydroTileLayer.addTo(map);
      }
    } else if (kind === 'topo') {
      if (topoTileLayer) {
        map.removeLayer(topoTileLayer);
        topoTileLayer = null;
      }
      if (enabled) {
        topoTileLayer = L.tileLayer(
          'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
          { maxNativeZoom: 17, maxZoom: 22, opacity: 0.45, crossOrigin: 'anonymous' }
        );
        topoTileLayer.addTo(map);
      }
    }
  }

  function syncFeatureGroupVisibility() {
    if (state.layerVisibility.buildings) buildingsGroup.addTo(map);
    else map.removeLayer(buildingsGroup);

    if (state.layerVisibility.silos) silosGroup.addTo(map);
    else map.removeLayer(silosGroup);

    if (state.layerVisibility.fields) fieldsGroup.addTo(map);
    else map.removeLayer(fieldsGroup);

    if (state.layerVisibility.boundaries) boundariesGroup.addTo(map);
    else map.removeLayer(boundariesGroup);

    if (state.layerVisibility.measures) measuresGroup.addTo(map);
    else map.removeLayer(measuresGroup);

    if (state.layerVisibility.hazards) hazardsGroup.addTo(map);
    else map.removeLayer(hazardsGroup);

    if (state.layerVisibility.pins) pinsGroup.addTo(map);
    else map.removeLayer(pinsGroup);
  }

  function renderLayerLists() {
    const zonesList = document.getElementById('zones-layer-list');
    const featuresList = document.getElementById('features-list');
    zonesList.innerHTML = '';
    featuresList.innerHTML = '';

    const zones = state.currentFarm?.zones || [];
    if (zones.length === 0) {
      zonesList.innerHTML = '<div class="muted-text">No underwriting zones drawn yet.</div>';
    } else {
      for (const z of zones) {
        const item = document.createElement('div');
        item.className =
          'layer-item' +
          (state.selectedItem?.kind === 'zone' && state.selectedItem?.id === z.id ? ' selected' : '');
        item.innerHTML = `
          <div class="layer-item-left">
            <input type="checkbox" ${z.visible ? 'checked' : ''} title="Toggle Zone Layer" />
            <span class="swatch-inline" style="background:${z.color}"></span>
            <div style="min-width:0">
              <div class="layer-item-title">${escapeHtml(z.name)}</div>
              <div class="layer-item-sub">${formatArea(z.area_sqm)}</div>
            </div>
          </div>
          <div class="layer-item-actions">
            <span class="risk-badge risk-${z.risk_tier}">${z.risk_tier}</span>
          </div>
        `;
        const checkbox = item.querySelector('input[type="checkbox"]');
        checkbox.addEventListener('click', (ev) => ev.stopPropagation());
        checkbox.addEventListener('change', async () => {
          z.visible = checkbox.checked;
          const grp = zoneLayerGroups.get(z.id);
          if (grp) {
            if (z.visible) grp.addTo(map);
            else map.removeLayer(grp);
          }
          await api(`/api/zones/${z.id}`, {
            method: 'PUT',
            body: JSON.stringify({ visible: z.visible }),
          });
        });
        item.addEventListener('click', () => {
          zoomToLayer('zone', z.id);
          openInspector('zone', z.id);
        });
        zonesList.appendChild(item);
      }
    }

    const features = state.currentFarm?.features || [];
    if (features.length === 0) {
      featuresList.innerHTML = '<div class="muted-text">No buildings or fields drawn yet.</div>';
    } else {
      for (const f of features) {
        const item = document.createElement('div');
        item.className =
          'layer-item' +
          (state.selectedItem?.kind === 'feature' && state.selectedItem?.id === f.id ? ' selected' : '');
        const isSmallArea = f.feature_type === 'building' || f.feature_type === 'silo';
        const isMeasure = f.feature_type === 'measure';
        const isHazard = f.feature_type === 'hazard';
        const isPin = f.feature_type === 'pin';
        const subMetric = isMeasure
          ? formatLength(f.perimeter_m)
          : isHazard
          ? `Buffer: ${formatLength(f.geojson?.properties?.buffer_m ?? 30.48)}`
          : isPin
          ? 'Site Pin'
          : formatArea(f.area_sqm, isSmallArea);
        const hasNotes = (f.notes || '').trim().length > 0;
        const expHits = isHazard ? getHazardExposures(f) : [];
        item.innerHTML = `
          <div class="layer-item-left">
            <span class="swatch-inline" style="background:${f.color}"></span>
            <div style="min-width:0">
              <div class="layer-item-title">${escapeHtml(f.name)}</div>
              <div class="layer-item-sub">${escapeHtml(f.subtype || f.feature_type)} · ${subMetric}</div>
            </div>
          </div>
          <div class="layer-item-actions">
            ${expHits.length ? `<span class="risk-badge risk-High" title="${expHits.length} structure(s) in buffer">!${expHits.length}</span>` : ''}
            ${hasNotes ? `<button type="button" class="btn btn-ghost btn-xs btn-note-pop" title="View Free-Form Notes">Notes</button>` : ''}
            <span class="layer-item-sub">${f.insured_value ? formatCurrency(f.insured_value) : ''}</span>
          </div>
        `;
        const noteBtn = item.querySelector('.btn-note-pop');
        if (noteBtn) {
          noteBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openNotesModal(f.id);
          });
        }
        item.addEventListener('click', () => {
          zoomToLayer('feature', f.id);
          openInspector('feature', f.id);
        });
        featuresList.appendChild(item);
      }
    }
  }

  function zoomToLayer(kind, id) {
    const layer = layerIndex.get(`${kind}:${id}`);
    if (!layer) return;
    if (layer.getBounds) {
      map.fitBounds(layer.getBounds(), { padding: [50, 50], maxZoom: 19 });
    } else if (layer.getLatLng) {
      map.setView(layer.getLatLng(), 18);
    }
  }

  function updateSummaryStats() {
    if (!state.currentFarm) return;
    const features = state.currentFarm.features || [];
    const zones = state.currentFarm.zones || [];

    const buildings = features.filter((f) => f.feature_type === 'building' || f.feature_type === 'silo');
    const fields = features.filter((f) => f.feature_type === 'field');

    const bldgVal = buildings.reduce((s, b) => s + (Number(b.insured_value) || 0), 0);
    const fieldArea = fields.reduce((s, f) => s + (Number(f.area_sqm) || 0), 0);
    const zoneArea = zones.reduce((s, z) => s + (Number(z.area_sqm) || 0), 0);
    const totalVal = features.reduce((s, f) => s + (Number(f.insured_value) || 0), 0);

    document.getElementById('stat-buildings').textContent = buildings.length;
    document.getElementById('stat-buildings-val').textContent = formatCurrency(bldgVal);
    document.getElementById('stat-fields').textContent = fields.length;
    document.getElementById('stat-fields-area').textContent = formatArea(fieldArea);
    document.getElementById('stat-zones').textContent = zones.length;
    document.getElementById('stat-zones-area').textContent = formatArea(zoneArea);
    document.getElementById('stat-total-insured').textContent = formatCurrency(totalVal);
    document.getElementById('stat-total-area').textContent = formatArea(fieldArea);
  }

  // --- Inspector ---
  function openInspector(kind, id) {
    state.selectedItem = { kind, id };
    renderLayerLists();

    const panel = document.getElementById('inspector-panel');
    const form = document.getElementById('inspector-form');
    const meas = document.getElementById('inspector-measurements');
    panel.classList.remove('hidden');

    if (window.innerWidth <= 900) {
      const rightSb = document.querySelector('.right-sidebar');
      if (rightSb.classList.contains('collapsed')) {
        rightSb.classList.remove('collapsed');
        document.getElementById('btn-toggle-right').textContent = '▶';
      }
    }

    if (kind === 'zone') {
      const z = state.currentFarm.zones.find((x) => x.id === id);
      if (!z) return;
      document.getElementById('inspector-title').textContent = 'Underwriting Zone';
      meas.innerHTML = `Area: ${formatArea(z.area_sqm)}<br/>Perimeter: ${formatLength(z.perimeter_m)}`;
      form.innerHTML = `
        <label><span>Zone Name</span><input type="text" id="ins-name" value="${escapeAttr(z.name)}" required /></label>
        <div class="form-row-2">
          <label><span>Zone Type</span>
            <select id="ins-zone-type">
              ${renderSelectOptionsHtml('zone', z.zone_type)}
            </select>
          </label>
          <label><span>Risk Tier</span>
            <select id="ins-risk">
              ${['Low', 'Moderate', 'High', 'Critical']
                .map((r) => `<option value="${r}" ${z.risk_tier === r ? 'selected' : ''}>${r}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="form-row-2">
          <label><span>Coverage Limit ($)</span><input type="number" id="ins-limit" value="${z.coverage_limit || 0}" /></label>
          <label><span>Deductible ($)</span><input type="number" id="ins-deductible" value="${z.deductible || 0}" /></label>
        </div>
        <label><span>Layer Color</span><input type="color" id="ins-color" value="${z.color}" style="height:32px;padding:2px" /></label>
        <label><span>Underwriting Notes</span><textarea id="ins-notes" rows="2">${escapeHtml(z.notes || '')}</textarea></label>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary btn-sm">Save Zone</button>
          <button type="button" id="btn-del-item" class="btn btn-danger-ghost btn-sm">Delete</button>
        </div>
      `;
      attachCustomSelectHandler(document.getElementById('ins-zone-type'), 'zone');
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        const updated = await api(`/api/zones/${z.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: document.getElementById('ins-name').value,
            zone_type: document.getElementById('ins-zone-type').value,
            risk_tier: document.getElementById('ins-risk').value,
            coverage_limit: Number(document.getElementById('ins-limit').value) || 0,
            deductible: Number(document.getElementById('ins-deductible').value) || 0,
            color: document.getElementById('ins-color').value,
            notes: document.getElementById('ins-notes').value,
          }),
        });
        const idx = state.currentFarm.zones.findIndex((x) => x.id === z.id);
        state.currentFarm.zones[idx] = updated;
        renderFarmLayers();
      };
      document.getElementById('btn-del-item').onclick = async () => {
        if (!confirm(`Delete zone "${z.name}"?`)) return;
        await api(`/api/zones/${z.id}`, { method: 'DELETE' });
        state.currentFarm.zones = state.currentFarm.zones.filter((x) => x.id !== z.id);
        closeInspector();
        renderFarmLayers();
      };
    } else {
      const f = state.currentFarm.features.find((x) => x.id === id);
      if (!f) return;
      const isBldg = f.feature_type === 'building';
      const isSilo = f.feature_type === 'silo';
      const isMeasure = f.feature_type === 'measure';
      const isHazard = f.feature_type === 'hazard';
      const isPin = f.feature_type === 'pin';
      const isPointMarker = isHazard || isPin;
      document.getElementById('inspector-title').textContent = isBldg
        ? 'Building Asset'
        : isSilo
        ? 'Silo / Grain Bin'
        : isMeasure
        ? 'Distance Measurement'
        : isHazard
        ? 'Hazard & Exposure Buffer'
        : isPin
        ? 'Site Access / Utility Pin'
        : f.feature_type === 'field'
        ? 'Field / Parcel'
        : 'Property Border';

      if (isMeasure) {
        meas.innerHTML = `Measured Distance: <strong>${formatLength(f.perimeter_m)}</strong>`;
      } else if (isSilo) {
        const radiusM = f.geojson?.properties?.radius_m || Math.sqrt((f.area_sqm || 0) / Math.PI);
        const nearW = getNearestFireWater(f);
        const waterLine = nearW ? `<br/>Nearest Water/Hydrant: <strong>${formatLength(nearW.distance_m)}</strong> (${escapeHtml(nearW.pin.name)})` : '';
        meas.innerHTML = `Diameter: ${formatLength(radiusM * 2)}<br/>Footprint: ${formatArea(f.area_sqm, true)}<br/>Circumference: ${formatLength(f.perimeter_m)}${waterLine}`;
      } else if (isHazard) {
        const bufM = Number(f.geojson?.properties?.buffer_m ?? 30.48);
        const exposures = getHazardExposures(f);
        meas.innerHTML = `Buffer Radius: <strong>${formatLength(bufM)}</strong>` +
          (exposures.length
            ? `<div class="exposure-alert" style="margin-top:6px;margin-bottom:0">⚠ Exposure Warning: ${exposures.map((e) => escapeHtml(e.name)).join(', ')} inside buffer!</div>`
            : '<br/>No buildings/silos inside buffer.');
      } else if (isPin) {
        const c = f.geojson?.geometry?.coordinates || [0, 0];
        meas.innerHTML = `Coordinates: ${Number(c[1]).toFixed(5)}, ${Number(c[0]).toFixed(5)}`;
      } else {
        const nearW = isBldg ? getNearestFireWater(f) : null;
        const waterLine = nearW ? `<br/>Nearest Water/Hydrant: <strong>${formatLength(nearW.distance_m)}</strong> (${escapeHtml(nearW.pin.name)})` : '';
        meas.innerHTML = `Area: ${formatArea(f.area_sqm, isBldg)}<br/>Perimeter: ${formatLength(f.perimeter_m)}${waterLine}`;
      }

      const listKeyForSubtype = isBldg
        ? 'building'
        : isSilo
        ? 'silo'
        : isHazard
        ? 'hazard'
        : isPin
        ? 'pin'
        : f.feature_type === 'field'
        ? 'field'
        : null;

      const subtypeOptions = listKeyForSubtype
        ? getListOptions(listKeyForSubtype, f.subtype)
        : isMeasure
        ? ['Structure Separation', 'Setback Distance', 'Utility / Road Clearance', 'Other']
        : ['Perimeter', 'Easement', 'Fence Line'];

      const zoneOptions = (state.currentFarm.zones || [])
        .map((z) => `<option value="${z.id}" ${f.zone_id === z.id ? 'selected' : ''}>${escapeHtml(z.name)}</option>`)
        .join('');

      form.innerHTML = `
        <label><span>Name / Label</span><input type="text" id="ins-name" value="${escapeAttr(f.name)}" required /></label>
        <div class="form-row-2">
          <label><span>Category / Type</span>
            <select id="ins-subtype">
              ${
                listKeyForSubtype
                  ? renderSelectOptionsHtml(listKeyForSubtype, f.subtype)
                  : subtypeOptions.map((o) => `<option value="${o}" ${f.subtype === o ? 'selected' : ''}>${o}</option>`).join('')
              }
            </select>
          </label>
          ${
            isMeasure || isPointMarker
              ? `<label><span>Color</span><input type="color" id="ins-color" value="${f.color}" style="height:32px;padding:2px" /></label>`
              : `<label><span>Insured Value ($)</span><input type="number" id="ins-val" value="${f.insured_value || 0}" /></label>`
          }
        </div>
        ${
          !isMeasure && !isPointMarker
            ? `<label><span>Assigned Underwriting Zone</span>
                <select id="ins-zone-id">
                  <option value="">-- Unassigned --</option>
                  ${zoneOptions}
                </select>
              </label>`
            : ''
        }
        ${
          isHazard
            ? `<label><span>Exposure Buffer Radius (ft)</span><input type="number" id="ins-buffer-ft" min="0" step="5" value="${Math.round((Number(f.geojson?.properties?.buffer_m ?? 30.48)) * 3.28084)}" /></label>`
            : ''
        }
        ${
          isBldg
            ? (() => {
                const m = f.metadata || {};
                const subLower = (f.subtype || '').toLowerCase();
                const showBarn = subLower.includes('barn') || subLower.includes('poultry');
                const showPoultry = subLower.includes('poultry');
                return `
          <div class="form-row-2">
            <label><span>Construction</span><input type="text" id="ins-const" value="${escapeAttr(f.construction_type || '')}" placeholder="Steel, Wood, Masonry" /></label>
            <label><span>Roof Type</span><input type="text" id="ins-roof" value="${escapeAttr(f.roof_type || '')}" placeholder="Metal, Shingle" /></label>
          </div>
          <div class="form-row-2">
            <label><span>Year Built</span><input type="text" id="ins-year" value="${escapeAttr(f.year_built || '')}" placeholder="e.g. 2016" /></label>
            <label><span>Heat Source</span>
              <select id="ins-heat-source">
                ${renderSelectOptionsHtml('heat_source', m.heat_source || 'None / Unheated')}
              </select>
            </label>
          </div>
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-top:4px">Year of Updates</div>
          <div class="form-row-2" style="grid-template-columns:1fr 1fr 1fr">
            <label><span>Roof</span><input type="text" id="ins-upd-roof" value="${escapeAttr(m.roof_updated_year || '')}" placeholder="Year" /></label>
            <label><span>Electrical</span><input type="text" id="ins-upd-elec" value="${escapeAttr(m.electrical_updated_year || '')}" placeholder="Year" /></label>
            <label><span>Plumbing</span><input type="text" id="ins-upd-plumb" value="${escapeAttr(m.plumbing_updated_year || '')}" placeholder="Year" /></label>
          </div>
          <div id="ins-barn-vent-wrap" class="${showBarn ? '' : 'hidden'}" style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;display:flex;flex-direction:column;gap:6px">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#93c5fd">Barn Ventilation &amp; Airflow</div>
            <div class="form-row-2">
              <label><span>Air Inlets (#)</span><input type="number" id="ins-inlet-count" min="0" value="${escapeAttr(m.inlet_count || '')}" placeholder="e.g. 24" /></label>
              <label><span>Inlet Size</span><input type="text" id="ins-inlet-size" value="${escapeAttr(m.inlet_size || '')}" placeholder='e.g. 12" x 24"' /></label>
            </div>
            <div class="form-row-2">
              <label><span>Airflow Fans (#)</span><input type="number" id="ins-fan-count" min="0" value="${escapeAttr(m.fan_count || '')}" placeholder="e.g. 8" /></label>
              <label><span>Fan Size</span><input type="text" id="ins-fan-size" value="${escapeAttr(m.fan_size || '')}" placeholder='e.g. 36" / 48"' /></label>
            </div>
            <label><span>Airflow Capacity (CFM)</span><input type="text" id="ins-airflow-cfm" value="${escapeAttr(m.airflow_cfm || '')}" placeholder="e.g. 85,000 CFM" /></label>
          </div>
          <div id="ins-poultry-wrap" class="${showPoultry ? '' : 'hidden'}">
            <label><span>Flock Size</span><input type="text" id="ins-flock-size" value="${escapeAttr(m.flock_size || '')}" placeholder="e.g. 25,000 birds" /></label>
          </div>
          <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;display:flex;flex-direction:column;gap:4px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-muted)">Risk Protection Checklist</span>
              <span id="ins-risk-grade" class="risk-badge risk-Low">${computeRiskGrade(m.risk_checks)}</span>
            </div>
            ${RISK_CHECKS.map((rc) => {
              const checked = (m.risk_checks || []).includes(rc.id) ? 'checked' : '';
              return `<label class="check-row" style="font-size:12px"><input type="checkbox" class="ins-risk-cb" value="${rc.id}" ${checked} /><span>${escapeHtml(rc.label)}</span></label>`;
            }).join('')}
          </div>
        `;
              })()
            : isSilo
            ? `
          <div class="form-row-2">
            <label><span>Construction</span>
              <select id="ins-const">
                ${['Galvanized Steel', 'Concrete Stave', 'Poured Concrete', 'Glass-Lined Steel', 'Fiberglass', 'Other']
                  .map((c) => `<option value="${c}" ${f.construction_type === c ? 'selected' : ''}>${c}</option>`)
                  .join('')}
              </select>
            </label>
            <label><span>Capacity</span><input type="text" id="ins-capacity" value="${escapeAttr(f.capacity || '')}" placeholder="e.g. 25,000 bu / 400 tons" /></label>
          </div>
          <div class="form-row-2">
            <label><span>Height</span><input type="text" id="ins-silo-height" value="${escapeAttr(f.silo_height || '')}" placeholder="e.g. 60 ft / 18 m" /></label>
            <label><span>Year Built</span><input type="text" id="ins-year" value="${escapeAttr(f.year_built || '')}" placeholder="e.g. 2019" /></label>
          </div>
        `
            : f.feature_type === 'field'
            ? `<label><span>Irrigation / Drainage</span><input type="text" id="ins-irrig" value="${escapeAttr(f.irrigation || '')}" placeholder="Center Pivot, Dryland, Tile" /></label>`
            : ''
        }
        ${!isMeasure && !isPointMarker ? `<label><span>Color</span><input type="color" id="ins-color" value="${f.color}" style="height:32px;padding:2px" /></label>` : ''}
        <label>
          <span style="display:flex;justify-content:space-between;align-items:center">
            <span>Free-Form Underwriting Notes</span>
            <button type="button" id="btn-expand-notes" class="btn btn-ghost btn-xs">Expand Notes</button>
          </span>
          <textarea id="ins-notes" rows="4" placeholder="Free-form notes, hazards, roof/electrical condition, separation details...">${escapeHtml(f.notes || '')}</textarea>
        </label>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary btn-sm">Save</button>
          <button type="button" id="btn-del-item" class="btn btn-danger-ghost btn-sm">Delete</button>
        </div>
      `;
      if (listKeyForSubtype) {
        const subEl = document.getElementById('ins-subtype');
        attachCustomSelectHandler(subEl, listKeyForSubtype, () => {
          if (!isBldg) return;
          const v = (subEl.value || '').toLowerCase();
          document.getElementById('ins-barn-vent-wrap')?.classList.toggle('hidden', !(v.includes('barn') || v.includes('poultry')));
          document.getElementById('ins-poultry-wrap')?.classList.toggle('hidden', !v.includes('poultry'));
        });
      }
      if (isBldg) {
        attachCustomSelectHandler(document.getElementById('ins-heat-source'), 'heat_source');
        form.querySelectorAll('.ins-risk-cb').forEach((cb) => {
          cb.addEventListener('change', () => {
            const checkedIds = Array.from(form.querySelectorAll('.ins-risk-cb:checked')).map((x) => x.value);
            document.getElementById('ins-risk-grade').textContent = computeRiskGrade(checkedIds);
          });
        });
      }
      document.getElementById('btn-expand-notes').onclick = () => openNotesModal(f.id);
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        const payload = {
          name: document.getElementById('ins-name').value,
          subtype: document.getElementById('ins-subtype').value,
          color: document.getElementById('ins-color').value,
          notes: document.getElementById('ins-notes').value,
        };
        if (!isMeasure && !isPointMarker) {
          payload.insured_value = Number(document.getElementById('ins-val').value) || 0;
          payload.zone_id = document.getElementById('ins-zone-id').value || null;
        }
        if (isHazard) {
          const ft = Number(document.getElementById('ins-buffer-ft').value) || 0;
          const updatedGeo = {
            ...f.geojson,
            properties: { ...(f.geojson?.properties || {}), buffer_m: ft / 3.280839895 },
          };
          payload.geojson = updatedGeo;
        }
        if (isBldg) {
          payload.construction_type = document.getElementById('ins-const').value;
          payload.roof_type = document.getElementById('ins-roof').value;
          payload.year_built = document.getElementById('ins-year').value;
          payload.metadata = {
            ...(f.metadata || {}),
            heat_source: document.getElementById('ins-heat-source').value,
            roof_updated_year: document.getElementById('ins-upd-roof').value.trim(),
            electrical_updated_year: document.getElementById('ins-upd-elec').value.trim(),
            plumbing_updated_year: document.getElementById('ins-upd-plumb').value.trim(),
            inlet_count: document.getElementById('ins-inlet-count').value.trim(),
            inlet_size: document.getElementById('ins-inlet-size').value.trim(),
            fan_count: document.getElementById('ins-fan-count').value.trim(),
            fan_size: document.getElementById('ins-fan-size').value.trim(),
            airflow_cfm: document.getElementById('ins-airflow-cfm').value.trim(),
            flock_size: document.getElementById('ins-flock-size').value.trim(),
            risk_checks: Array.from(form.querySelectorAll('.ins-risk-cb:checked')).map((x) => x.value),
          };
        } else if (isSilo) {
          payload.construction_type = document.getElementById('ins-const').value;
          payload.capacity = document.getElementById('ins-capacity').value;
          payload.silo_height = document.getElementById('ins-silo-height').value;
          payload.year_built = document.getElementById('ins-year').value;
        } else if (f.feature_type === 'field') {
          payload.irrigation = document.getElementById('ins-irrig').value;
        }
        const updated = await api(`/api/features/${f.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        const idx = state.currentFarm.features.findIndex((x) => x.id === f.id);
        state.currentFarm.features[idx] = updated;
        renderFarmLayers();
      };
      document.getElementById('btn-del-item').onclick = async () => {
        if (!confirm(`Delete "${f.name}"?`)) return;
        await api(`/api/features/${f.id}`, { method: 'DELETE' });
        state.currentFarm.features = state.currentFarm.features.filter((x) => x.id !== f.id);
        closeInspector();
        renderFarmLayers();
      };
    }

    // Append Inspection Photos Gallery for any selected Zone or Feature
    renderInspectorPhotosSection(kind, id);
  }

  async function renderInspectorPhotosSection(kind, id) {
    const form = document.getElementById('inspector-form');
    const existing = document.getElementById('inspector-photos-box');
    if (existing) existing.remove();

    const box = document.createElement('div');
    box.id = 'inspector-photos-box';
    box.style.marginTop = '12px';
    box.style.paddingTop = '10px';
    box.style.borderTop = '1px solid var(--border)';
    box.innerHTML = `
      <div class="section-header" style="margin-bottom:6px">
        <span>Site Inspection Photos</span>
        <div style="display:flex;gap:4px">
          <label class="btn btn-ghost btn-xs" style="cursor:pointer;margin:0;flex-direction:row" title="Take photo with camera on mobile/tablet">
            📷 Camera
            <input type="file" id="ins-camera-input" accept="image/*" capture="environment" style="display:none" />
          </label>
          <label class="btn btn-ghost btn-xs" style="cursor:pointer;margin:0;flex-direction:row">
            + Upload
            <input type="file" id="ins-photo-input" accept="image/*" style="display:none" />
          </label>
        </div>
      </div>
      <div id="ins-photo-grid" class="photo-grid"></div>
    `;
    form.parentNode.appendChild(box);

    const grid = document.getElementById('ins-photo-grid');
    const param = kind === 'zone' ? `zone_id=${id}` : `feature_id=${id}`;
    const photos = await api(`/api/farms/${state.currentFarm.id}/photos?${param}`);
    if (photos.length === 0) {
      grid.innerHTML = '<div class="muted-text" style="grid-column:1/-1">No inspection photos attached yet.</div>';
    } else {
      for (const p of photos) {
        const wrap = document.createElement('div');
        wrap.className = 'photo-thumb-wrap';
        const hasPhotoNotes = (p.notes || '').trim().length > 0;
        wrap.innerHTML = `
          <img src="${p.data_url}" alt="${escapeAttr(p.caption || p.filename)}" title="${escapeAttr((p.caption || p.filename) + (hasPhotoNotes ? ' — ' + p.notes : ''))}" />
          ${hasPhotoNotes ? `<span style="position:absolute;bottom:2px;left:2px;background:rgba(11,17,29,0.85);color:#93c5fd;font-size:10px;padding:1px 4px;border-radius:3px" title="Has Photo Notes">📝</span>` : ''}
          <button type="button" class="photo-del-btn" title="Delete Photo">✕</button>
        `;
        wrap.querySelector('img').onclick = () => openPhotoModal(p, kind, id);
        wrap.querySelector('.photo-del-btn').onclick = async () => {
          if (!confirm('Delete this inspection photo?')) return;
          await api(`/api/photos/${p.id}`, { method: 'DELETE' });
          renderInspectorPhotosSection(kind, id);
        };
        grid.appendChild(wrap);
      }
    }

    const handlePhotoFile = async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const caption = prompt('Optional photo caption (e.g. Roof condition, Main breaker):', file.name) || file.name;
      const dataUrl = await resizeImageToDataUrl(file, 1100, 0.78);
      const created = await api(`/api/farms/${state.currentFarm.id}/photos`, {
        method: 'POST',
        body: JSON.stringify({
          feature_id: kind === 'feature' ? id : null,
          zone_id: kind === 'zone' ? id : null,
          filename: file.name,
          caption,
          data_url: dataUrl,
        }),
      });
      await renderInspectorPhotosSection(kind, id);
      openPhotoModal(created, kind, id);
    };
    document.getElementById('ins-photo-input').onchange = handlePhotoFile;
    document.getElementById('ins-camera-input').onchange = handlePhotoFile;
  }

  function openPhotoModal(photo, kind, ownerId) {
    const modal = document.getElementById('photo-modal');
    document.getElementById('photo-modal-title').textContent = photo.caption || photo.filename || 'Inspection Photo';
    document.getElementById('photo-modal-img').src = photo.data_url;
    document.getElementById('photo-modal-meta').textContent =
      `File: ${photo.filename || 'photo.jpg'} · Uploaded ${new Date(photo.created_at).toLocaleString()}`;
    document.getElementById('photo-modal-caption').value = photo.caption || '';
    document.getElementById('photo-modal-notes').value = photo.notes || '';

    const dlBtn = document.getElementById('btn-photo-download');
    dlBtn.href = photo.data_url;
    dlBtn.download = photo.filename || 'inspection-photo.jpg';

    document.getElementById('btn-photo-fullsize').onclick = () => {
      const w = window.open('', '_blank');
      if (w) {
        w.document.write(
          `<title>${escapeHtml(photo.caption || photo.filename)}</title><body style="margin:0;background:#0b0f17;display:flex;align-items:center;justify-content:center;min-height:100vh"><img src="${photo.data_url}" style="max-width:96vw;max-height:96vh"/></body>`
        );
      }
    };

    document.getElementById('btn-photo-delete').onclick = async () => {
      if (!confirm('Delete this inspection photo?')) return;
      await api(`/api/photos/${photo.id}`, { method: 'DELETE' });
      modal.classList.add('hidden');
      renderInspectorPhotosSection(kind, ownerId);
    };

    document.getElementById('photo-modal-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const updated = await api(`/api/photos/${photo.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          caption: document.getElementById('photo-modal-caption').value.trim(),
          notes: document.getElementById('photo-modal-notes').value,
        }),
      });
      photo.caption = updated.caption;
      photo.notes = updated.notes;
      modal.classList.add('hidden');
      renderInspectorPhotosSection(kind, ownerId);
    };

    modal.classList.remove('hidden');
  }

  function resizeImageToDataUrl(file, maxWidth, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, maxWidth / img.width);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
        img.src = e.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function closeInspector() {
    state.selectedItem = null;
    document.getElementById('inspector-panel').classList.add('hidden');
    renderLayerLists();
  }

  let activeNotesFeatureId = null;
  function openNotesModal(featId) {
    const f = (state.currentFarm?.features || []).find((x) => x.id === featId);
    if (!f) return;
    activeNotesFeatureId = featId;
    document.getElementById('notes-modal-title').textContent = `Notes — ${f.name}`;
    document.getElementById('notes-modal-meta').textContent = `${f.subtype || f.feature_type} · ${
      f.feature_type === 'measure' ? formatLength(f.perimeter_m) : formatArea(f.area_sqm, f.feature_type === 'building' || f.feature_type === 'silo')
    }`;
    document.getElementById('notes-modal-text').value = f.notes || '';
    document.getElementById('notes-modal').classList.remove('hidden');
  }

  // --- Farm Loading & Portfolio ---
  async function loadFarms(selectId = null) {
    state.farms = await api('/api/farms');
    const sel = document.getElementById('farm-select');
    sel.innerHTML = '';
    for (const f of state.farms) {
      const opt = document.createElement('option');
      opt.value = f.id;
      const roleTag =
        f.access_role && f.access_role !== 'owner'
          ? ` [Shared · ${f.access_role === 'edit' ? 'Edit' : 'View'}]`
          : '';
      const woPrefix = f.work_order_id ? `${f.work_order_id} · ` : '';
      opt.textContent = `${woPrefix}${f.name} (${f.farm_type})${roleTag}`;
      sel.appendChild(opt);
    }
    const targetId = selectId || (state.farms[0] && state.farms[0].id);
    if (targetId) {
      sel.value = targetId;
      await loadFarm(targetId);
    } else {
      state.currentFarm = null;
      clearAllFarmLayers();
      renderLayerLists();
      document.getElementById('farm-form').reset();
      document.getElementById('btn-share-farm').classList.add('hidden');
      document.getElementById('btn-delete-farm').classList.add('hidden');
    }
  }

  async function loadFarm(farmId) {
    closeInspector();
    state.currentFarm = await api(`/api/farms/${farmId}`);
    const f = state.currentFarm;
    const isOwner = !f.access_role || f.access_role === 'owner';
    const canEdit = isOwner || f.access_role === 'edit';

    document.getElementById('btn-share-farm').classList.toggle('hidden', !isOwner);
    document.getElementById('btn-delete-farm').classList.toggle('hidden', !isOwner);
    document.getElementById('draw-toolbar').classList.toggle('hidden', !canEdit);
    document.querySelector('#farm-form button[type="submit"]').disabled = !canEdit;

    document.getElementById('farm-work-order').value = f.work_order_id || '';
    document.getElementById('farm-name').value = f.name || '';
    const farmTypeEl = document.getElementById('farm-type');
    populateSelectElement(farmTypeEl, 'farm_type', f.farm_type || 'Row Crop');
    attachCustomSelectHandler(farmTypeEl, 'farm_type');
    document.getElementById('farm-policy').value = f.policy_number || '';
    document.getElementById('farm-insured').value = f.insured_name || '';
    document.getElementById('farm-address').value = f.address || '';
    document.getElementById('farm-notes').value = f.notes || '';

    map.setView([f.center_lat || 42.0205, f.center_lng || -93.7445], f.zoom || 16);
    renderFarmLayers();
  }

  // --- Geocoding / Search ---
  async function handleSearch(query) {
    const q = query.trim();
    if (!q) return;

    // Check direct "lat, lng"
    const coordMatch = q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (coordMatch) {
      const lat = parseFloat(coordMatch[1]);
      const lng = parseFloat(coordMatch[2]);
      map.setView([lat, lng], 17);
      return;
    }

    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`
      );
      const data = await res.json();
      if (data && data.length > 0) {
        map.setView([parseFloat(data[0].lat), parseFloat(data[0].lon)], 16);
      } else {
        alert('Location not found. Try a more specific address or paste lat, lng coordinates.');
      }
    } catch {
      alert('Geocoder unavailable. You can paste lat, lng coordinates directly (e.g. 42.0205, -93.7445).');
    }
  }

  // --- Export with Layer Options ---
  function openExportModal() {
    const checklist = document.getElementById('export-zones-checklist');
    checklist.innerHTML = '';
    const zones = state.currentFarm?.zones || [];
    if (zones.length === 0) {
      checklist.innerHTML = '<div class="muted-text">No underwriting zones defined.</div>';
    } else {
      for (const z of zones) {
        const lbl = document.createElement('label');
        lbl.className = 'check-row';
        lbl.innerHTML = `
          <input type="checkbox" class="exp-zone-cb" value="${z.id}" ${z.visible ? 'checked' : ''} />
          <span class="swatch-inline" style="background:${z.color}"></span>
          <span>${escapeHtml(z.name)}</span>
        `;
        checklist.appendChild(lbl);
      }
    }
    document.getElementById('export-modal').classList.remove('hidden');
  }

  function getExportSelection() {
    const selectedZoneIds = new Set(
      Array.from(document.querySelectorAll('.exp-zone-cb:checked')).map((el) => el.value)
    );
    return {
      includeBase: document.getElementById('exp-base').checked,
      includeBuildings: document.getElementById('exp-buildings').checked,
      includeFields: document.getElementById('exp-fields').checked,
      includeBoundaries: document.getElementById('exp-boundaries').checked,
      includeMeasures: document.getElementById('exp-measures').checked,
      includeHazards: document.getElementById('exp-hazards').checked,
      selectedZoneIds,
    };
  }

  async function withExportVisibility(sel, fn) {
    // Temporarily apply chosen export layer visibility, run fn, then restore
    const prevBase = map.hasLayer(baseTileLayer);
    const prevLabels = labelsTileLayer ? map.hasLayer(labelsTileLayer) : false;
    const prevBuildings = state.layerVisibility.buildings;
    const prevSilos = state.layerVisibility.silos;
    const prevFields = state.layerVisibility.fields;
    const prevBoundaries = state.layerVisibility.boundaries;
    const prevMeasures = state.layerVisibility.measures;
    const prevHazards = state.layerVisibility.hazards;
    const prevPins = state.layerVisibility.pins;
    const prevZoneVis = new Map();

    if (!sel.includeBase) {
      if (baseTileLayer) map.removeLayer(baseTileLayer);
      if (labelsTileLayer) map.removeLayer(labelsTileLayer);
    }
    state.layerVisibility.buildings = sel.includeBuildings;
    state.layerVisibility.silos = sel.includeBuildings;
    state.layerVisibility.fields = sel.includeFields;
    state.layerVisibility.boundaries = sel.includeBoundaries;
    state.layerVisibility.measures = sel.includeMeasures;
    state.layerVisibility.hazards = sel.includeHazards;
    state.layerVisibility.pins = sel.includeHazards;
    syncFeatureGroupVisibility();

    for (const z of state.currentFarm.zones || []) {
      prevZoneVis.set(z.id, z.visible);
      const grp = zoneLayerGroups.get(z.id);
      if (grp) {
        if (sel.selectedZoneIds.has(z.id)) grp.addTo(map);
        else map.removeLayer(grp);
      }
    }

    await new Promise((r) => setTimeout(r, 250));
    try {
      return await fn();
    } finally {
      if (prevBase && baseTileLayer) baseTileLayer.addTo(map).bringToBack();
      if (prevLabels && labelsTileLayer) labelsTileLayer.addTo(map);
      state.layerVisibility.buildings = prevBuildings;
      state.layerVisibility.silos = prevSilos;
      state.layerVisibility.fields = prevFields;
      state.layerVisibility.boundaries = prevBoundaries;
      state.layerVisibility.measures = prevMeasures;
      state.layerVisibility.hazards = prevHazards;
      state.layerVisibility.pins = prevPins;
      syncFeatureGroupVisibility();
      for (const z of state.currentFarm.zones || []) {
        const grp = zoneLayerGroups.get(z.id);
        if (grp) {
          if (prevZoneVis.get(z.id)) grp.addTo(map);
          else map.removeLayer(grp);
        }
      }
    }
  }

  async function captureMapDataUrl(sel) {
    return withExportVisibility(sel, async () => {
      // Wait an extra animation frame so Leaflet Canvas redraws cleanly
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 150)));
      const mapEl = document.getElementById('map');
      const canvas = await html2canvas(mapEl, {
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#0b0f17',
        scale: 2,
        ignoreElements: (el) => el.classList && el.classList.contains('leaflet-control-zoom'),
      });
      return canvas.toDataURL('image/png');
    });
  }

  function loadImageAsync(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function buildExportLegendItems(sel) {
    const items = [];
    const f = state.currentFarm;
    const feats = f?.features || [];
    const zones = (f?.zones || []).filter((z) => sel.selectedZoneIds.has(z.id));

    for (const z of zones) {
      items.push({ color: z.color || '#f59e0b', dashed: true, label: `${z.name} (${z.risk_tier} Risk)` });
    }
    if (sel.includeBuildings) {
      const bCount = feats.filter((x) => x.feature_type === 'building').length;
      const sCount = feats.filter((x) => x.feature_type === 'silo').length;
      if (bCount) items.push({ color: '#3b82f6', label: `Buildings (${bCount})` });
      if (sCount) items.push({ color: '#06b6d4', label: `Silos & Grain Bins (${sCount})` });
    }
    if (sel.includeFields) {
      const flCount = feats.filter((x) => x.feature_type === 'field').length;
      if (flCount) items.push({ color: '#22c55e', label: `Fields & Parcels (${flCount})` });
    }
    if (sel.includeBoundaries) {
      const bdCount = feats.filter((x) => x.feature_type === 'boundary').length;
      if (bdCount) items.push({ color: '#a855f7', label: `Property Borders (${bdCount})` });
    }
    if (sel.includeMeasures) {
      const mCount = feats.filter((x) => x.feature_type === 'measure').length;
      if (mCount) items.push({ color: '#f43f5e', dashed: true, label: `Distance Measurements (${mCount})` });
    }
    if (sel.includeHazards) {
      const hCount = feats.filter((x) => x.feature_type === 'hazard').length;
      const pCount = feats.filter((x) => x.feature_type === 'pin').length;
      if (hCount) items.push({ color: '#f97316', dashed: true, label: `Hazards & Buffers (${hCount})` });
      if (pCount) {
        const pinTypes = Array.from(new Set(feats.filter((x) => x.feature_type === 'pin').map((x) => x.subtype))).slice(0, 4);
        items.push({ color: '#eab308', label: `Site Pins (${pCount}${pinTypes.length ? ': ' + pinTypes.join(', ') : ''})` });
      }
    }
    return items;
  }

  async function cropDataUrlToAspect(rawDataUrl, targetAspect) {
    const img = await loadImageAsync(rawDataUrl);
    if (!img || !targetAspect || targetAspect <= 0) return rawDataUrl;
    const srcAspect = img.width / img.height;
    if (Math.abs(srcAspect - targetAspect) < 0.005) return rawDataUrl;

    let sx = 0;
    let sy = 0;
    let sw = img.width;
    let sh = img.height;
    if (srcAspect > targetAspect) {
      sw = Math.max(1, Math.round(img.height * targetAspect));
      sx = Math.round((img.width - sw) / 2);
    } else {
      sh = Math.max(1, Math.round(img.width / targetAspect));
      sy = Math.round((img.height - sh) / 2);
    }

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL('image/png');
  }

  async function composeBrandedMapPng(rawDataUrl, sel, targetPageAspect = null) {
    let mapImg = await loadImageAsync(rawDataUrl);
    if (!mapImg) return rawDataUrl;

    const headerH = 116;
    if (targetPageAspect && targetPageAspect > 0) {
      const currentFullAspect = mapImg.width / (mapImg.height + headerH);
      let mapTargetAspect;
      if (currentFullAspect > targetPageAspect) {
        const targetW = Math.max(120, Math.round((mapImg.height + headerH) * targetPageAspect));
        mapTargetAspect = targetW / mapImg.height;
      } else {
        const targetTotalH = Math.round(mapImg.width / targetPageAspect);
        const targetMapH = Math.max(120, targetTotalH - headerH);
        mapTargetAspect = mapImg.width / targetMapH;
      }
      const croppedUrl = await cropDataUrlToAspect(rawDataUrl, mapTargetAspect);
      const croppedImg = await loadImageAsync(croppedUrl);
      if (croppedImg) mapImg = croppedImg;
    }

    const logoImg = await loadImageAsync('logo.jpg');
    const f = state.currentFarm || {};
    const w = mapImg.width;
    const h = mapImg.height + headerH;

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');

    // Header Bar
    ctx.fillStyle = '#0b111d';
    ctx.fillRect(0, 0, w, headerH);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, headerH - 1);
    ctx.lineTo(w, headerH - 1);
    ctx.stroke();

    // Logo + AgriShield GIS
    const padX = 28;
    if (logoImg) {
      ctx.drawImage(logoImg, padX, 20, 74, 74);
    }
    const textX = logoImg ? padX + 92 : padX;
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 30px Inter, -apple-system, sans-serif';
    ctx.fillText(f.name || 'Farm Map', textX, 52);

    ctx.fillStyle = '#93c5fd';
    ctx.font = '600 20px Inter, -apple-system, sans-serif';
    const metaParts = [
      'AgriShield GIS',
      f.work_order_id || '',
      f.farm_type || '',
      f.policy_number ? `Policy #${f.policy_number}` : '',
      new Date().toLocaleDateString(),
    ].filter(Boolean);
    ctx.fillText(metaParts.join('  ·  '), textX, 86);

    // Draw Map
    ctx.drawImage(mapImg, 0, headerH);

    // Legend Overlay (Bottom-Right)
    const legendItems = buildExportLegendItems(sel);
    if (legendItems.length > 0) {
      const rowH = 34;
      const boxW = Math.min(540, Math.max(340, w * 0.34));
      const boxH = 54 + legendItems.length * rowH + 14;
      const bx = w - boxW - 24;
      const by = h - boxH - 36;

      ctx.fillStyle = 'rgba(11, 17, 29, 0.88)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, 12);
      else ctx.rect(bx, by, boxW, boxH);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#93c5fd';
      ctx.font = 'bold 20px Inter, -apple-system, sans-serif';
      ctx.fillText('MAP LEGEND', bx + 18, by + 34);

      legendItems.forEach((it, idx) => {
        const ry = by + 62 + idx * rowH;
        ctx.fillStyle = it.color;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.fillRect(bx + 18, ry - 16, 20, 20);
        ctx.strokeRect(bx + 18, ry - 16, 20, 20);

        ctx.fillStyle = '#f1f5f9';
        ctx.font = '500 19px Inter, -apple-system, sans-serif';
        const maxChars = 44;
        const txt = it.label.length > maxChars ? it.label.slice(0, maxChars - 1) + '…' : it.label;
        ctx.fillText(txt, bx + 48, ry);
      });
    }

    return out.toDataURL('image/png');
  }

  async function handleExportPNG() {
    const sel = getExportSelection();
    const rawDataUrl = await captureMapDataUrl(sel);
    const dataUrl = await composeBrandedMapPng(rawDataUrl, sel);
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${(state.currentFarm?.name || 'farm').replace(/\s+/g, '_')}_map.png`;
    a.click();
    document.getElementById('export-modal').classList.add('hidden');
  }

  async function handleExportPDFMap() {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      alert('PDF library is still loading. Please try again in a moment.');
      return;
    }
    const sizeKey = document.getElementById('exp-pdf-size').value;
    const orient = document.getElementById('exp-pdf-orient').value;
    const sizeDimsIn = {
      letter: [8.5, 11],
      legal: [8.5, 14],
      tabloid: [11, 17],
      archd: [24, 36],
      a4: [8.27, 11.69],
      a3: [11.69, 16.54],
    };
    const dims = sizeDimsIn[sizeKey] || [8.5, 11];
    const pageW = orient === 'landscape' ? Math.max(dims[0], dims[1]) : Math.min(dims[0], dims[1]);
    const pageH = orient === 'landscape' ? Math.min(dims[0], dims[1]) : Math.max(dims[0], dims[1]);
    const margin = 0.25;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;

    const sel = getExportSelection();
    const rawDataUrl = await captureMapDataUrl(sel);
    const dataUrl = await composeBrandedMapPng(rawDataUrl, sel, availW / availH);
    const img = await loadImageAsync(dataUrl);
    if (!img) return;

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({
      orientation: orient,
      unit: 'in',
      format: [pageW, pageH],
    });

    const imgRatio = img.width / img.height;
    let drawW = availW;
    let drawH = drawW / imgRatio;
    if (drawH > availH) {
      drawH = availH;
      drawW = drawH * imgRatio;
    }
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    pdf.setFillColor(11, 17, 29);
    pdf.rect(0, 0, pageW, pageH, 'F');
    pdf.addImage(dataUrl, 'PNG', x, y, drawW, drawH);
    pdf.save(`${(state.currentFarm?.name || 'farm').replace(/\s+/g, '_')}_map_${sizeKey}.pdf`);
    document.getElementById('export-modal').classList.add('hidden');
  }

  // --- Interactive Map Builder / Print Composer ---
  const PDF_PAGE_DIMS = {
    letter: [8.5, 11],
    legal: [8.5, 14],
    tabloid: [11, 17],
    archd: [24, 36],
    a4: [8.27, 11.69],
    a3: [11.69, 16.54],
  };

  let mbRawMapDataUrl = null;

  async function openMapBuilder() {
    const sel = getExportSelection();
    const rawDataUrl = await captureMapDataUrl(sel);
    mbRawMapDataUrl = rawDataUrl;
    document.getElementById('export-modal').classList.add('hidden');

    document.getElementById('mb-size').value = document.getElementById('exp-pdf-size').value;
    document.getElementById('mb-orient').value = document.getElementById('exp-pdf-orient').value;

    const f = state.currentFarm || {};
    document.getElementById('mb-title-farm').textContent = f.name || 'Farm Map';
    const metaParts = [
      'AgriShield GIS',
      f.work_order_id || '',
      f.farm_type || '',
      f.policy_number ? `Policy #${f.policy_number}` : '',
      new Date().toLocaleDateString(),
    ].filter(Boolean);
    document.getElementById('mb-title-meta').textContent = metaParts.join(' · ');

    const legendItems = buildExportLegendItems(sel);
    const legEl = document.getElementById('mb-legend-items');
    legEl.innerHTML = legendItems.length
      ? legendItems
          .map(
            (it) => `<div class="mb-leg-row">
              <span class="mb-leg-swatch" style="background:${it.color}"></span>
              <span>${escapeHtml(it.label)}</span>
            </div>`
          )
          .join('')
      : '<div class="muted-text">No layers selected</div>';

    await updateMapBuilderPaperSize();
    resetMapBuilderPositions();
    document.getElementById('map-builder-modal').classList.remove('hidden');
  }

  async function updateMapBuilderPaperSize() {
    const sizeKey = document.getElementById('mb-size').value;
    const orient = document.getElementById('mb-orient').value;
    const dims = PDF_PAGE_DIMS[sizeKey] || [8.5, 11];
    const wIn = orient === 'landscape' ? Math.max(dims[0], dims[1]) : Math.min(dims[0], dims[1]);
    const hIn = orient === 'landscape' ? Math.min(dims[0], dims[1]) : Math.max(dims[0], dims[1]);

    const paper = document.getElementById('mb-paper');
    const maxW = Math.min(920, window.innerWidth * 0.88);
    const maxH = Math.min(580, window.innerHeight * 0.66);
    const scale = Math.min(maxW / wIn, maxH / hIn);
    paper.style.width = `${Math.round(wIn * scale)}px`;
    paper.style.height = `${Math.round(hIn * scale)}px`;

    if (mbRawMapDataUrl) {
      document.getElementById('mb-map-img').src = await cropDataUrlToAspect(mbRawMapDataUrl, wIn / hIn);
    }
  }

  function resetMapBuilderPositions() {
    const titleBox = document.getElementById('mb-title-box');
    const legendBox = document.getElementById('mb-legend-box');
    titleBox.style.left = '14px';
    titleBox.style.top = '14px';
    titleBox.style.right = 'auto';
    titleBox.style.bottom = 'auto';

    legendBox.style.left = 'auto';
    legendBox.style.top = 'auto';
    legendBox.style.right = '14px';
    legendBox.style.bottom = '14px';
  }

  function makeBuilderDraggable(el) {
    let active = null;
    const start = (clientX, clientY) => {
      const paper = document.getElementById('mb-paper');
      const pRect = paper.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.left = `${eRect.left - pRect.left}px`;
      el.style.top = `${eRect.top - pRect.top}px`;
      active = {
        offsetX: clientX - eRect.left,
        offsetY: clientY - eRect.top,
        pRect,
        eW: eRect.width,
        eH: eRect.height,
      };
    };
    const move = (clientX, clientY) => {
      if (!active) return;
      const x = Math.max(4, Math.min(active.pRect.width - active.eW - 4, clientX - active.pRect.left - active.offsetX));
      const y = Math.max(4, Math.min(active.pRect.height - active.eH - 4, clientY - active.pRect.top - active.offsetY));
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    };
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      start(e.clientX, e.clientY);
    });
    window.addEventListener('mousemove', (e) => move(e.clientX, e.clientY));
    window.addEventListener('mouseup', () => { active = null; });
    el.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (t) start(t.clientX, t.clientY);
    }, { passive: true });
    window.addEventListener('touchmove', (e) => {
      if (!active) return;
      const t = e.touches[0];
      if (t) move(t.clientX, t.clientY);
    }, { passive: true });
    window.addEventListener('touchend', () => { active = null; });
  }

  async function captureBuilderPngDataUrl() {
    const paper = document.getElementById('mb-paper');
    const canvas = await html2canvas(paper, {
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#0b0f17',
      scale: 3,
    });
    return canvas.toDataURL('image/png');
  }

  async function downloadBuilderPNG() {
    const dataUrl = await captureBuilderPngDataUrl();
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${(state.currentFarm?.name || 'farm').replace(/\s+/g, '_')}_custom_map.png`;
    a.click();
  }

  async function downloadBuilderPDF() {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      alert('PDF library is still loading. Please try again in a moment.');
      return;
    }
    const dataUrl = await captureBuilderPngDataUrl();
    const sizeKey = document.getElementById('mb-size').value;
    const orient = document.getElementById('mb-orient').value;
    const dims = PDF_PAGE_DIMS[sizeKey] || [8.5, 11];
    const pageW = orient === 'landscape' ? Math.max(dims[0], dims[1]) : Math.min(dims[0], dims[1]);
    const pageH = orient === 'landscape' ? Math.min(dims[0], dims[1]) : Math.max(dims[0], dims[1]);

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: orient, unit: 'in', format: [pageW, pageH] });
    pdf.addImage(dataUrl, 'PNG', 0, 0, pageW, pageH);
    pdf.save(`${(state.currentFarm?.name || 'farm').replace(/\s+/g, '_')}_map_${sizeKey}.pdf`);
  }

  function handleExportGeoJSON() {
    const sel = getExportSelection();
    const features = [];

    for (const z of state.currentFarm.zones || []) {
      if (!sel.selectedZoneIds.has(z.id)) continue;
      features.push({
        ...z.geojson,
        properties: {
          layer: 'underwriting_zone',
          name: z.name,
          zone_type: z.zone_type,
          risk_tier: z.risk_tier,
          coverage_limit: z.coverage_limit,
          deductible: z.deductible,
          area_sqm: z.area_sqm,
          perimeter_m: z.perimeter_m,
          notes: z.notes,
        },
      });
    }

    for (const f of state.currentFarm.features || []) {
      if ((f.feature_type === 'building' || f.feature_type === 'silo') && !sel.includeBuildings) continue;
      if (f.feature_type === 'field' && !sel.includeFields) continue;
      if (f.feature_type === 'boundary' && !sel.includeBoundaries) continue;
      if (f.feature_type === 'measure' && !sel.includeMeasures) continue;
      if ((f.feature_type === 'hazard' || f.feature_type === 'pin') && !sel.includeHazards) continue;
      features.push({
        ...f.geojson,
        properties: {
          layer: f.feature_type,
          name: f.name,
          subtype: f.subtype,
          insured_value: f.insured_value,
          construction_type: f.construction_type,
          roof_type: f.roof_type,
          year_built: f.year_built,
          irrigation: f.irrigation,
          capacity: f.capacity,
          silo_height: f.silo_height,
          area_sqm: f.area_sqm,
          perimeter_m: f.perimeter_m,
          notes: f.notes,
        },
      });
    }

    const fc = {
      type: 'FeatureCollection',
      name: state.currentFarm.name,
      features,
    };
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.currentFarm.name || 'farm').replace(/\s+/g, '_')}.geojson`;
    a.click();
    URL.revokeObjectURL(url);
    document.getElementById('export-modal').classList.add('hidden');
  }

  function csvCell(v) {
    const s = String(v ?? '').replace(/"/g, '""');
    return `"${s}"`;
  }

  function handleExportCSV() {
    const sel = getExportSelection();
    const f = state.currentFarm;
    const rows = [
      ['AgriShield GIS Underwriting Schedule'],
      ['Farm Name', f.name, 'Farm Type', f.farm_type, 'Policy #', f.policy_number || '', 'Insured', f.insured_name || '', 'Address', f.address || ''],
      [],
      ['Section', 'Name', 'Category / Type', 'Risk / Construction', 'Area / Footprint', 'Length / Buffer', 'Insured Value / Limit', 'Capacity / Deductible', 'Extra (Roof/Year/Height/Irrigation)', 'Notes'],
    ];

    for (const z of f.zones || []) {
      if (!sel.selectedZoneIds.has(z.id)) continue;
      rows.push([
        'Underwriting Zone', z.name, z.zone_type, z.risk_tier,
        formatArea(z.area_sqm), formatLength(z.perimeter_m),
        z.coverage_limit || 0, `Deductible: ${z.deductible || 0}`, '', z.notes || '',
      ]);
    }

    for (const item of f.features || []) {
      const t = item.feature_type;
      if ((t === 'building' || t === 'silo') && !sel.includeBuildings) continue;
      if (t === 'field' && !sel.includeFields) continue;
      if (t === 'boundary' && !sel.includeBoundaries) continue;
      if (t === 'measure' && !sel.includeMeasures) continue;
      if ((t === 'hazard' || t === 'pin') && !sel.includeHazards) continue;

      const isSmall = t === 'building' || t === 'silo';
      const areaStr = t === 'measure' || t === 'hazard' || t === 'pin' ? '' : formatArea(item.area_sqm, isSmall);
      const lenStr = t === 'hazard'
        ? `Buffer: ${formatLength(item.geojson?.properties?.buffer_m ?? 30.48)}`
        : t === 'pin'
        ? ''
        : formatLength(item.perimeter_m);
      const extra = [item.roof_type, item.year_built, item.silo_height, item.irrigation].filter(Boolean).join(' | ');
      rows.push([
        t.toUpperCase(), item.name, item.subtype, item.construction_type || '',
        areaStr, lenStr, item.insured_value || 0, item.capacity || '', extra, item.notes || '',
      ]);
    }

    const csv = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(f.name || 'farm').replace(/\s+/g, '_')}_schedule.csv`;
    a.click();
    URL.revokeObjectURL(url);
    document.getElementById('export-modal').classList.add('hidden');
  }

  async function handlePrintReport() {
    const sel = getExportSelection();
    const imgData = await captureMapDataUrl(sel);
    document.getElementById('export-modal').classList.add('hidden');

    const f = state.currentFarm;
    const photos = await api(`/api/farms/${f.id}/photos`).catch(() => []);
    const zones = (f.zones || []).filter((z) => sel.selectedZoneIds.has(z.id));
    const buildings = sel.includeBuildings
      ? (f.features || []).filter((x) => x.feature_type === 'building')
      : [];
    const silos = sel.includeBuildings
      ? (f.features || []).filter((x) => x.feature_type === 'silo')
      : [];
    const fields = sel.includeFields
      ? (f.features || []).filter((x) => x.feature_type === 'field')
      : [];
    const measures = sel.includeMeasures
      ? (f.features || []).filter((x) => x.feature_type === 'measure')
      : [];
    const hazards = sel.includeHazards
      ? (f.features || []).filter((x) => x.feature_type === 'hazard' || x.feature_type === 'pin')
      : [];

    const reportEl = document.getElementById('print-report');
    reportEl.innerHTML = `
      <div class="report-toolbar">
        <button type="button" class="btn btn-primary btn-sm" onclick="window.print()">Print / Save as PDF</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-close-report">Close Preview</button>
      </div>
      ${buildReportBrandHeaderHtml()}
      <div class="report-header">
        <div>
          <h1>${escapeHtml(f.name)} — Underwriting GIS Report</h1>
          <div class="report-meta">
            <strong>Work Order ID:</strong> ${escapeHtml(f.work_order_id || 'N/A')} &nbsp;|&nbsp;
            <strong>Farm Type:</strong> ${escapeHtml(f.farm_type)} &nbsp;|&nbsp;
            <strong>Policy #:</strong> ${escapeHtml(f.policy_number || 'N/A')} &nbsp;|&nbsp;
            <strong>Insured:</strong> ${escapeHtml(f.insured_name || 'N/A')} &nbsp;|&nbsp;
            <strong>Location:</strong> ${escapeHtml(f.address || 'N/A')}
          </div>
        </div>
        <div class="report-meta">Generated ${new Date().toLocaleDateString()}</div>
      </div>

      <img src="${imgData}" class="report-map-img" alt="Farm Map Snapshot" />

      ${
        zones.length
          ? `<h3>Underwriting Zones (${zones.length})</h3>
             <table class="report-table">
               <thead><tr><th>Zone Name</th><th>Type</th><th>Risk Tier</th><th>Area</th><th>Coverage Limit</th><th>Deductible</th><th>Notes</th></tr></thead>
               <tbody>
                 ${zones
                   .map(
                     (z) => `<tr>
                       <td><span class="swatch-inline" style="background:${z.color}"></span> ${escapeHtml(z.name)}</td>
                       <td>${escapeHtml(z.zone_type)}</td>
                       <td>${escapeHtml(z.risk_tier)}</td>
                       <td>${formatArea(z.area_sqm)}</td>
                       <td>${formatCurrency(z.coverage_limit)}</td>
                       <td>${formatCurrency(z.deductible)}</td>
                       <td>${escapeHtml(z.notes || '')}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>`
          : ''
      }

      ${
        buildings.length
          ? `<h3>Buildings (${buildings.length})</h3>
             <table class="report-table">
               <thead><tr><th>Name</th><th>Type</th><th>Area</th><th>Insured Value</th><th>Construction / Roof</th><th>Year</th><th>Notes</th></tr></thead>
               <tbody>
                 ${buildings
                   .map(
                     (b) => `<tr>
                       <td>${escapeHtml(b.name)}</td>
                       <td>${escapeHtml(b.subtype)}</td>
                       <td>${formatArea(b.area_sqm, true)}</td>
                       <td>${formatCurrency(b.insured_value)}</td>
                       <td>${escapeHtml([b.construction_type, b.roof_type].filter(Boolean).join(' / ') || '-')}</td>
                       <td>${escapeHtml(b.year_built || '-')}</td>
                       <td>${escapeHtml(b.notes || '')}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>`
          : ''
      }

      ${
        silos.length
          ? `<h3>Silos &amp; Grain Bins (${silos.length})</h3>
             <table class="report-table">
               <thead><tr><th>Name</th><th>Type</th><th>Footprint</th><th>Construction</th><th>Capacity</th><th>Height</th><th>Insured Value</th><th>Notes</th></tr></thead>
               <tbody>
                 ${silos
                   .map(
                     (s) => `<tr>
                       <td>${escapeHtml(s.name)}</td>
                       <td>${escapeHtml(s.subtype)}</td>
                       <td>${formatArea(s.area_sqm, true)}</td>
                       <td>${escapeHtml(s.construction_type || '-')}</td>
                       <td>${escapeHtml(s.capacity || '-')}</td>
                       <td>${escapeHtml(s.silo_height || '-')}</td>
                       <td>${formatCurrency(s.insured_value)}</td>
                       <td>${escapeHtml(s.notes || '')}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>`
          : ''
      }

      ${
        measures.length
          ? `<h3>Structure Separation &amp; Distance Measurements (${measures.length})</h3>
             <table class="report-table">
               <thead><tr><th>Label</th><th>Category</th><th>Measured Distance</th><th>Notes</th></tr></thead>
               <tbody>
                 ${measures
                   .map(
                     (m) => `<tr>
                       <td>${escapeHtml(m.name)}</td>
                       <td>${escapeHtml(m.subtype)}</td>
                       <td>${formatLength(m.perimeter_m)}</td>
                       <td>${escapeHtml(m.notes || '')}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>`
          : ''
      }

      ${
        fields.length
          ? `<h3>Fields &amp; Parcels (${fields.length})</h3>
             <table class="report-table">
               <thead><tr><th>Name</th><th>Crop / Use</th><th>Area</th><th>Perimeter</th><th>Insured Value</th><th>Irrigation</th></tr></thead>
               <tbody>
                 ${fields
                   .map(
                     (fl) => `<tr>
                       <td>${escapeHtml(fl.name)}</td>
                       <td>${escapeHtml(fl.subtype)}</td>
                       <td>${formatArea(fl.area_sqm)}</td>
                       <td>${formatLength(fl.perimeter_m)}</td>
                       <td>${formatCurrency(fl.insured_value)}</td>
                       <td>${escapeHtml(fl.irrigation || '-')}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>`
          : ''
      }
      ${
        hazards.length
          ? `<h3>Hazards, Buffers &amp; Site Pins (${hazards.length})</h3>
             <table class="report-table">
               <thead><tr><th>Name</th><th>Category</th><th>Buffer / Exposures</th><th>Notes</th></tr></thead>
               <tbody>
                 ${hazards
                   .map((h) => {
                     const isH = h.feature_type === 'hazard';
                     const buf = isH ? formatLength(h.geojson?.properties?.buffer_m ?? 30.48) : 'Site Pin';
                     const exp = isH ? getHazardExposures(h).map((e) => e.name).join(', ') : '';
                     return `<tr>
                       <td>${escapeHtml(h.name)}</td>
                       <td>${escapeHtml(h.subtype)}</td>
                       <td>${buf}${exp ? ` (Exposures: ${escapeHtml(exp)})` : ''}</td>
                       <td>${escapeHtml(h.notes || '')}</td>
                     </tr>`;
                   })
                   .join('')}
               </tbody>
             </table>`
          : ''
      }

      ${
        photos.length
          ? `<h3>Site Inspection Photos (${photos.length})</h3>
             <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:8px">
               ${photos
                 .map(
                   (p) => `<div style="border:1px solid #cbd5e1;border-radius:6px;padding:6px">
                     <img src="${p.data_url}" style="width:100%;height:140px;object-fit:cover;border-radius:4px" />
                     <div style="font-size:11px;font-weight:600;margin-top:4px;color:#0f172a">${escapeHtml(p.caption || p.filename)}</div>
                     ${p.notes ? `<div style="font-size:11px;margin-top:2px;color:#475569">${escapeHtml(p.notes)}</div>` : ''}
                   </div>`
                 )
                 .join('')}
             </div>`
          : ''
      }
    `;
    reportEl.classList.remove('hidden');
    document.getElementById('btn-close-report').onclick = () =>
      reportEl.classList.add('hidden');
  }

  // --- Utilities ---
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/"/g, '&quot;');
  }

  // --- Event Wiring ---
  function bindEvents() {
    document.getElementById('search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      handleSearch(document.getElementById('search-input').value);
    });

    document.querySelectorAll('.unit-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.settings.units = btn.dataset.unit;
        document.querySelectorAll('.unit-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        await api('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ units: state.settings.units }),
        });
        renderFarmLayers();
        if (state.selectedItem) openInspector(state.selectedItem.kind, state.selectedItem.id);
      });
    });

    document.getElementById('farm-select').addEventListener('change', (e) => {
      loadFarm(e.target.value);
    });

    document.getElementById('farm-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.currentFarm) return;
      const updated = await api(`/api/farms/${state.currentFarm.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          work_order_id: document.getElementById('farm-work-order').value.trim(),
          name: document.getElementById('farm-name').value,
          farm_type: document.getElementById('farm-type').value,
          policy_number: document.getElementById('farm-policy').value,
          insured_name: document.getElementById('farm-insured').value,
          address: document.getElementById('farm-address').value,
          notes: document.getElementById('farm-notes').value,
        }),
      });
      state.currentFarm = updated;
      await loadFarms(updated.id);
    });

    document.getElementById('btn-save-view').addEventListener('click', async () => {
      if (!state.currentFarm) return;
      const c = map.getCenter();
      await api(`/api/farms/${state.currentFarm.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          center_lat: c.lat,
          center_lng: c.lng,
          zoom: map.getZoom(),
        }),
      });
      alert('Saved current map center and zoom as default view for this farm.');
    });

    document.getElementById('btn-delete-farm').addEventListener('click', async () => {
      if (!state.currentFarm) return;
      if (state.farms.length <= 1) {
        alert('Create another farm before deleting the last remaining farm.');
        return;
      }
      if (!confirm(`Delete farm "${state.currentFarm.name}" and all its mapped layers?`)) return;
      await api(`/api/farms/${state.currentFarm.id}`, { method: 'DELETE' });
      await loadFarms();
    });

    // Draw buttons
    document.querySelectorAll('.draw-btn[data-draw]').forEach((btn) => {
      btn.addEventListener('click', () => startDraw(btn.dataset.draw));
    });
    document.getElementById('btn-draw-zone-quick').addEventListener('click', () => startDraw('zone'));
    document.getElementById('btn-cancel-draw').addEventListener('click', () => {
      map.pm.disableDraw();
      clearDrawButtons();
    });
    document.getElementById('btn-edit-mode').addEventListener('click', () => toggleEditMode());
    document.getElementById('btn-locate-me').addEventListener('click', toggleLocateMe);
    document.getElementById('btn-import-modal').addEventListener('click', () => {
      document.getElementById('import-modal').classList.remove('hidden');
    });
    document.getElementById('import-form').addEventListener('submit', handleImportSubmit);

    // Collapsible Sidebars
    const leftSb = document.querySelector('.left-sidebar');
    const rightSb = document.querySelector('.right-sidebar');
    const btnLeft = document.getElementById('btn-toggle-left');
    const btnRight = document.getElementById('btn-toggle-right');

    btnLeft.addEventListener('click', () => {
      const collapsed = leftSb.classList.toggle('collapsed');
      btnLeft.textContent = collapsed ? '▶' : '◀';
      setTimeout(() => map && map.invalidateSize(), 220);
    });
    btnRight.addEventListener('click', () => {
      const collapsed = rightSb.classList.toggle('collapsed');
      btnRight.textContent = collapsed ? '◀' : '▶';
      setTimeout(() => map && map.invalidateSize(), 220);
    });
    document.getElementById('btn-close-left-mobile').addEventListener('click', () => {
      leftSb.classList.add('collapsed');
      btnLeft.textContent = '▶';
      setTimeout(() => map && map.invalidateSize(), 220);
    });
    document.getElementById('btn-close-right-mobile').addEventListener('click', () => {
      rightSb.classList.add('collapsed');
      btnRight.textContent = '◀';
      setTimeout(() => map && map.invalidateSize(), 220);
    });

    // Collapsible sections inside Right Sidebar
    rightSb.querySelectorAll('.panel-section:not(.inspector-section) .section-header').forEach((hdr) => {
      hdr.style.cursor = 'pointer';
      hdr.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const sec = hdr.closest('.panel-section');
        Array.from(sec.children).forEach((child) => {
          if (child !== hdr) child.classList.toggle('hidden');
        });
      });
    });

    // Collapsible & Movable Draw Toolbar
    const drawBar = document.getElementById('draw-toolbar');
    const btnToggleDraw = document.getElementById('btn-toggle-draw');
    btnToggleDraw.addEventListener('click', () => {
      const collapsed = drawBar.classList.toggle('collapsed');
      btnToggleDraw.textContent = collapsed ? '▸' : '▾';
    });

    const dragHandle = document.getElementById('draw-drag-handle');
    let dragState = null;
    const startDrag = (clientX, clientY) => {
      const mapRect = document.getElementById('map-container').getBoundingClientRect();
      const barRect = drawBar.getBoundingClientRect();
      dragState = {
        offsetX: clientX - barRect.left,
        offsetY: clientY - barRect.top,
        mapRect,
      };
    };
    const moveDrag = (clientX, clientY) => {
      if (!dragState) return;
      const x = Math.max(8, Math.min(dragState.mapRect.width - 80, clientX - dragState.mapRect.left - dragState.offsetX));
      const y = Math.max(8, Math.min(dragState.mapRect.height - 44, clientY - dragState.mapRect.top - dragState.offsetY));
      drawBar.style.left = `${x}px`;
      drawBar.style.top = `${y}px`;
    };
    dragHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startDrag(e.clientX, e.clientY);
    });
    window.addEventListener('mousemove', (e) => moveDrag(e.clientX, e.clientY));
    window.addEventListener('mouseup', () => { dragState = null; });
    dragHandle.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (t) startDrag(t.clientX, t.clientY);
    }, { passive: true });
    window.addEventListener('touchmove', (e) => {
      if (!dragState) return;
      const t = e.touches[0];
      if (t) moveDrag(t.clientX, t.clientY);
    }, { passive: true });
    window.addEventListener('touchend', () => { dragState = null; });

    // Base Layer & Layer Toggles
    document.getElementById('base-layer-select').addEventListener('change', async (e) => {
      setBaseLayer(e.target.value);
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ base_layer: state.settings.base_layer }),
      });
    });

    document.getElementById('native-zoom-select').addEventListener('change', async (e) => {
      state.settings.native_zoom_cap = e.target.value;
      setBaseLayer(state.settings.base_layer);
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ native_zoom_cap: state.settings.native_zoom_cap }),
      });
    });

    document.getElementById('toggle-labels').addEventListener('change', (e) =>
      setLabelsLayer(e.target.checked)
    );
    document.getElementById('toggle-buildings').addEventListener('change', (e) => {
      state.layerVisibility.buildings = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-silos').addEventListener('change', (e) => {
      state.layerVisibility.silos = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-fields').addEventListener('change', (e) => {
      state.layerVisibility.fields = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-boundaries').addEventListener('change', (e) => {
      state.layerVisibility.boundaries = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-measures').addEventListener('change', (e) => {
      state.layerVisibility.measures = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-hazards').addEventListener('change', (e) => {
      state.layerVisibility.hazards = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-pins').addEventListener('change', (e) => {
      state.layerVisibility.pins = e.target.checked;
      syncFeatureGroupVisibility();
    });
    document.getElementById('toggle-hydro').addEventListener('change', (e) =>
      setOverlayLayer('hydro', e.target.checked)
    );
    document.getElementById('toggle-topo').addEventListener('change', (e) =>
      setOverlayLayer('topo', e.target.checked)
    );

    document.getElementById('btn-save-notes-modal').addEventListener('click', async () => {
      if (!activeNotesFeatureId) return;
      const notes = document.getElementById('notes-modal-text').value;
      const updated = await api(`/api/features/${activeNotesFeatureId}`, {
        method: 'PUT',
        body: JSON.stringify({ notes }),
      });
      const idx = state.currentFarm.features.findIndex((x) => x.id === activeNotesFeatureId);
      if (idx >= 0) state.currentFarm.features[idx] = updated;
      document.getElementById('notes-modal').classList.add('hidden');
      renderLayerLists();
      if (state.selectedItem?.kind === 'feature' && state.selectedItem?.id === activeNotesFeatureId) {
        const insNotes = document.getElementById('ins-notes');
        if (insNotes) insNotes.value = notes;
      }
    });

    document.getElementById('btn-close-inspector').addEventListener('click', closeInspector);

    // Modals
    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).classList.add('hidden');
      });
    });

    document.getElementById('btn-new-farm').addEventListener('click', () => {
      const nfTypeEl = document.getElementById('nf-type');
      populateSelectElement(nfTypeEl, 'farm_type', 'Row Crop');
      attachCustomSelectHandler(nfTypeEl, 'farm_type');
      document.getElementById('new-farm-modal').classList.remove('hidden');
    });

    document.getElementById('new-farm-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const c = map.getCenter();
      const created = await api('/api/farms', {
        method: 'POST',
        body: JSON.stringify({
          work_order_id: document.getElementById('nf-work-order').value.trim(),
          name: document.getElementById('nf-name').value,
          farm_type: document.getElementById('nf-type').value,
          policy_number: document.getElementById('nf-policy').value,
          insured_name: document.getElementById('nf-insured').value,
          address: document.getElementById('nf-address').value,
          center_lat: c.lat,
          center_lng: c.lng,
          zoom: map.getZoom(),
        }),
      });
      document.getElementById('new-farm-modal').classList.add('hidden');
      document.getElementById('new-farm-form').reset();
      await loadFarms(created.id);
    });

    document.getElementById('btn-settings-modal').addEventListener('click', () => {
      document.getElementById('set-mapbox').value = state.settings.mapbox_token || '';
      document.getElementById('set-google').value = state.settings.google_key || '';
      document.getElementById('set-custom-xyz').value = state.settings.custom_xyz_url || '';
      document.getElementById('set-custom-farm-types').value = state.settings.custom_farm_types || '';
      document.getElementById('set-custom-building-types').value = state.settings.custom_building_types || '';
      document.getElementById('set-custom-silo-types').value = state.settings.custom_silo_types || '';
      document.getElementById('set-custom-field-types').value = state.settings.custom_field_types || '';
      document.getElementById('set-custom-zone-types').value = state.settings.custom_zone_types || '';
      document.getElementById('set-custom-hazard-types').value = state.settings.custom_hazard_types || '';
      document.getElementById('set-custom-pin-types').value = state.settings.custom_pin_types || '';
      document.getElementById('set-custom-heat-sources').value = state.settings.custom_heat_sources || '';
      document.getElementById('settings-modal').classList.remove('hidden');
    });

    document.getElementById('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const updated = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          mapbox_token: document.getElementById('set-mapbox').value.trim(),
          google_key: document.getElementById('set-google').value.trim(),
          custom_xyz_url: document.getElementById('set-custom-xyz').value.trim(),
          custom_farm_types: document.getElementById('set-custom-farm-types').value.trim(),
          custom_building_types: document.getElementById('set-custom-building-types').value.trim(),
          custom_silo_types: document.getElementById('set-custom-silo-types').value.trim(),
          custom_field_types: document.getElementById('set-custom-field-types').value.trim(),
          custom_zone_types: document.getElementById('set-custom-zone-types').value.trim(),
          custom_hazard_types: document.getElementById('set-custom-hazard-types').value.trim(),
          custom_pin_types: document.getElementById('set-custom-pin-types').value.trim(),
          custom_heat_sources: document.getElementById('set-custom-heat-sources').value.trim(),
        }),
      });
      state.settings = { ...state.settings, ...updated };
      document.getElementById('settings-modal').classList.add('hidden');
      if (state.currentFarm) {
        populateSelectElement(document.getElementById('farm-type'), 'farm_type', document.getElementById('farm-type').value);
      }
      if (state.selectedItem) {
        openInspector(state.selectedItem.kind, state.selectedItem.id);
      }
    });

    document.getElementById('btn-export-modal').addEventListener('click', openExportModal);
    document.getElementById('btn-open-map-builder').addEventListener('click', openMapBuilder);
    document.getElementById('btn-do-pdf-map').addEventListener('click', handleExportPDFMap);

    // Interactive Map Builder Controls
    makeBuilderDraggable(document.getElementById('mb-title-box'));
    makeBuilderDraggable(document.getElementById('mb-legend-box'));
    document.getElementById('mb-size').addEventListener('change', updateMapBuilderPaperSize);
    document.getElementById('mb-orient').addEventListener('change', updateMapBuilderPaperSize);
    document.getElementById('mb-show-title').addEventListener('change', (e) => {
      document.getElementById('mb-title-box').classList.toggle('hidden', !e.target.checked);
    });
    document.getElementById('mb-show-legend').addEventListener('change', (e) => {
      document.getElementById('mb-legend-box').classList.toggle('hidden', !e.target.checked);
    });
    document.getElementById('btn-mb-reset').addEventListener('click', resetMapBuilderPositions);
    document.getElementById('btn-mb-png').addEventListener('click', downloadBuilderPNG);
    document.getElementById('btn-mb-pdf').addEventListener('click', downloadBuilderPDF);
    document.getElementById('btn-do-csv').addEventListener('click', handleExportCSV);
    document.getElementById('btn-do-png').addEventListener('click', handleExportPNG);
    document.getElementById('btn-do-geojson').addEventListener('click', handleExportGeoJSON);
    document.getElementById('btn-do-print-report').addEventListener('click', handlePrintReport);

    // Comprehensive Reports Modal
    document.getElementById('btn-reports-modal').addEventListener('click', openReportsModal);
    document.getElementById('report-type-select').addEventListener('change', renderActiveReportPreview);
    document.getElementById('btn-rep-csv').addEventListener('click', exportActiveReportCSV);
    document.getElementById('btn-rep-pdf').addEventListener('click', printActiveReportPDF);

    // Snapshots & Audit History
    document.getElementById('btn-history-modal').addEventListener('click', openHistoryModal);
    document.getElementById('snapshot-form').addEventListener('submit', handleCreateSnapshot);

    // Auth & User Management
    document.getElementById('auth-form').addEventListener('submit', handleAuthSubmit);
    document.getElementById('auth-2fa-form').addEventListener('submit', handle2FASubmit);
    document.getElementById('btn-2fa-back').addEventListener('click', () => showAuthOverlay(state.authMode));
    document.getElementById('btn-logout').addEventListener('click', handleLogout);
    document.getElementById('btn-users-modal').addEventListener('click', openUsersModal);
    document.getElementById('add-user-form').addEventListener('submit', handleAddUser);

    // Farm Sharing
    document.getElementById('btn-share-farm').addEventListener('click', openShareModal);
    document.getElementById('share-farm-form').addEventListener('submit', handleShareFarm);

    // Profile & Personalization Preferences
    document.getElementById('btn-prefs-modal').addEventListener('click', openPrefsModal);
    document.getElementById('prefs-form').addEventListener('submit', handleSavePrefs);
    document.getElementById('change-pw-form').addEventListener('submit', handleChangePassword);
    document.getElementById('btn-pref-use-view').addEventListener('click', () => {
      if (!map) return;
      const c = map.getCenter();
      document.getElementById('pref-home-coords').value = `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`;
      document.getElementById('pref-home-zoom').value = map.getZoom();
    });
  }

  function showAuthOverlay(mode) {
    state.authMode = mode;
    state.currentFarm = null;
    if (map) clearAllFarmLayers();
    document.getElementById('app').classList.add('hidden');

    const overlay = document.getElementById('auth-overlay');
    const title = document.getElementById('auth-title');
    const sub = document.getElementById('auth-subtitle');
    const emailWrap = document.getElementById('auth-email-wrap');
    const btn = document.getElementById('auth-submit-btn');
    const errEl = document.getElementById('auth-error');
    document.getElementById('auth-form').classList.remove('hidden');
    document.getElementById('auth-2fa-form').classList.add('hidden');
    errEl.classList.add('hidden');

    if (mode === 'setup') {
      title.textContent = 'Create Admin Account';
      sub.textContent = 'First-time setup: create the primary administrator account for AgriShield GIS.';
      emailWrap.classList.remove('hidden');
      btn.textContent = 'Create Admin & Enter';
    } else {
      title.textContent = 'Sign In';
      sub.textContent = 'Authorized underwriters only. Sign in to access mapped farms and policy data.';
      emailWrap.classList.add('hidden');
      btn.textContent = 'Sign In';
    }
    overlay.classList.remove('hidden');
  }

  function updateUserHeader() {
    const pill = document.getElementById('user-pill');
    const nameEl = document.getElementById('user-pill-name');
    const usersBtn = document.getElementById('btn-users-modal');
    if (state.user) {
      pill.classList.remove('hidden');
      const disp = state.user.preferences?.display_name;
      nameEl.textContent = disp ? `${disp} (${state.user.role})` : `${state.user.username} (${state.user.role})`;
      usersBtn.classList.toggle('hidden', state.user.role !== 'admin');
    } else {
      pill.classList.add('hidden');
      usersBtn.classList.add('hidden');
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    errEl.classList.add('hidden');
    const username = document.getElementById('auth-username').value.trim();
    const password = document.getElementById('auth-password').value;
    const email = document.getElementById('auth-email').value.trim();

    try {
      const endpoint = state.authMode === 'setup' ? '/api/auth/register' : '/api/auth/login';
      const data = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username, password, email }),
      });

      if (data.requires_2fa) {
        show2FAStep(data);
        return;
      }

      state.user = data.user;
      document.getElementById('auth-overlay').classList.add('hidden');
      document.getElementById('auth-form').reset();
      updateUserHeader();
      await loadProtectedApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  }

  function show2FAStep(data) {
    document.getElementById('auth-form').classList.add('hidden');
    const form2fa = document.getElementById('auth-2fa-form');
    const err2fa = document.getElementById('auth-2fa-error');
    const qrWrap = document.getElementById('auth-qr-wrap');
    const qrBox = document.getElementById('auth-qr-box');
    const sub = document.getElementById('auth-2fa-subtitle');
    err2fa.classList.add('hidden');
    document.getElementById('auth-2fa-code').value = '';

    if (data.setup_required) {
      document.getElementById('auth-title').textContent = 'Set Up Authenticator 2FA';
      sub.textContent = 'Scan this QR code with Google Authenticator, Apple Passwords, or 1Password, then enter the 6-digit code.';
      qrWrap.classList.remove('hidden');
      qrBox.innerHTML = '';
      if (window.QRCode) {
        new QRCode(qrBox, { text: data.otpauth_uri, width: 148, height: 148 });
      }
      document.getElementById('auth-2fa-secret').textContent = data.secret || '';
    } else {
      document.getElementById('auth-title').textContent = 'Two-Factor Verification';
      sub.textContent = 'Enter the 6-digit code from your Authenticator app to continue.';
      qrWrap.classList.add('hidden');
    }

    form2fa.classList.remove('hidden');
    document.getElementById('auth-2fa-code').focus();
  }

  async function handle2FASubmit(e) {
    e.preventDefault();
    const errEl = document.getElementById('auth-2fa-error');
    errEl.classList.add('hidden');
    const code = document.getElementById('auth-2fa-code').value.trim();

    try {
      const data = await api('/api/auth/verify-2fa', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      state.user = data.user;
      document.getElementById('auth-overlay').classList.add('hidden');
      document.getElementById('auth-form').reset();
      document.getElementById('auth-2fa-form').reset();
      updateUserHeader();
      await loadProtectedApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  }

  async function handleLogout() {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    updateUserHeader();
    showAuthOverlay('login');
  }

  async function openUsersModal() {
    document.getElementById('users-modal').classList.remove('hidden');
    await loadUsersList();
  }

  async function loadUsersList() {
    const listEl = document.getElementById('users-list');
    const users = await api('/api/users');
    listEl.innerHTML = '';
    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'layer-item';
      row.innerHTML = `
        <div class="layer-item-left">
          <div>
            <div class="layer-item-title">${escapeHtml(u.username)} <span class="layer-item-sub">(${u.role})</span></div>
            <div class="layer-item-sub">${escapeHtml(u.email || 'No email')} · ${u.totp_enabled ? '2FA Active' : '2FA Pending'}</div>
          </div>
        </div>
        <div class="layer-item-actions">
          <button type="button" class="btn btn-ghost btn-xs" data-reset-pw="${u.id}">Reset PW</button>
          <button type="button" class="btn btn-ghost btn-xs" data-reset-2fa="${u.id}">Reset 2FA</button>
          ${
            u.id !== state.user?.id
              ? `<button type="button" class="btn btn-danger-ghost btn-xs" data-del-user="${u.id}">Remove</button>`
              : `<span class="layer-item-sub">You</span>`
          }
        </div>
      `;
      row.querySelector('[data-reset-pw]').addEventListener('click', async () => {
        const pw = prompt(`Enter new password for "${u.username}" (min 6 chars):`);
        if (!pw) return;
        try {
          await api(`/api/users/${u.id}/reset-password`, {
            method: 'POST',
            body: JSON.stringify({ password: pw }),
          });
          alert(`Password updated for ${u.username}.`);
        } catch (err) {
          alert(err.message);
        }
      });
      row.querySelector('[data-reset-2fa]').addEventListener('click', async () => {
        if (!confirm(`Reset 2FA for "${u.username}"? They will scan a new QR code on next login.`)) return;
        await api(`/api/users/${u.id}/reset-2fa`, { method: 'POST' });
        await loadUsersList();
      });
      const delBtn = row.querySelector('[data-del-user]');
      if (delBtn) {
        delBtn.addEventListener('click', async () => {
          if (!confirm(`Remove account "${u.username}"?`)) return;
          await api(`/api/users/${u.id}`, { method: 'DELETE' });
          await loadUsersList();
        });
      }
      listEl.appendChild(row);
    }
  }

  async function handleAddUser(e) {
    e.preventDefault();
    try {
      await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('nu-username').value.trim(),
          email: document.getElementById('nu-email').value.trim(),
          role: document.getElementById('nu-role').value,
          password: document.getElementById('nu-password').value,
        }),
      });
      document.getElementById('add-user-form').reset();
      await loadUsersList();
    } catch (err) {
      alert(err.message);
    }
  }

  async function loadProtectedApp() {
    document.getElementById('app').classList.remove('hidden');
    if (!map) {
      initMap();
    } else {
      map.invalidateSize();
    }

    const savedSettings = await api('/api/settings');
    state.settings = { ...state.settings, ...savedSettings };

    applyUserPreferences(state.user?.preferences || {}, true);

    document.querySelectorAll('.unit-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.unit === state.settings.units);
    });
    document.getElementById('base-layer-select').value = state.settings.base_layer || 'google_sat';
    document.getElementById('native-zoom-select').value = state.settings.native_zoom_cap || 'auto';

    setBaseLayer(state.settings.base_layer || 'google_sat');
    setTimeout(() => map && map.invalidateSize(), 50);
    await loadFarms();
    if (!state.currentFarm && state.user?.preferences?.home_coords) {
      const m = state.user.preferences.home_coords.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
      if (m) map.setView([parseFloat(m[1]), parseFloat(m[2])], Number(state.user.preferences.home_zoom) || 16);
    }
  }

  function applyUserPreferences(prefs = {}, applyLayout = false) {
    const accentHoverMap = {
      '#3b82f6': '#2563eb',
      '#10b981': '#059669',
      '#06b6d4': '#0891b2',
      '#f59e0b': '#d97706',
      '#8b5cf6': '#7c3aed',
    };
    const accent = prefs.accent || '#3b82f6';
    document.documentElement.style.setProperty('--primary', accent);
    document.documentElement.style.setProperty('--primary-hover', accentHoverMap[accent] || accent);

    const glass = prefs.glass || 'frosted';
    const glassBg =
      glass === 'deep'
        ? 'rgba(7, 11, 18, 0.88)'
        : glass === 'light'
        ? 'rgba(15, 23, 42, 0.52)'
        : 'rgba(11, 17, 29, 0.68)';
    document.querySelectorAll('.topbar, .sidebar').forEach((el) => {
      el.style.background = glassBg;
    });

    if (prefs.units) state.settings.units = prefs.units;
    if (prefs.base_layer) state.settings.base_layer = prefs.base_layer;

    if (applyLayout) {
      const isMobile = window.innerWidth <= 900;
      const layout = isMobile ? 'both_collapsed' : (prefs.layout || 'both_open');
      const leftSb = document.querySelector('.left-sidebar');
      const rightSb = document.querySelector('.right-sidebar');
      const btnLeft = document.getElementById('btn-toggle-left');
      const btnRight = document.getElementById('btn-toggle-right');
      const hideLeft = layout === 'left_collapsed' || layout === 'both_collapsed';
      const hideRight = layout === 'right_collapsed' || layout === 'both_collapsed';
      leftSb.classList.toggle('collapsed', hideLeft);
      rightSb.classList.toggle('collapsed', hideRight);
      btnLeft.textContent = hideLeft ? '▶' : '◀';
      btnRight.textContent = hideRight ? '◀' : '▶';
    }
  }

  function openPrefsModal() {
    const p = state.user?.preferences || {};
    document.getElementById('pref-display-name').value = p.display_name || '';
    document.getElementById('pref-title').value = p.title || '';
    document.getElementById('pref-email').value = state.user?.email || '';
    document.getElementById('pref-company').value = p.company_name || '';
    document.getElementById('pref-company-logo').value = '';
    document.getElementById('pref-accent').value = p.accent || '#3b82f6';
    document.getElementById('pref-glass').value = p.glass || 'frosted';
    document.getElementById('pref-layout').value = p.layout || 'both_open';
    document.getElementById('pref-units').value = p.units || state.settings.units || 'both';
    document.getElementById('pref-base-layer').value = p.base_layer || state.settings.base_layer || 'google_sat';
    document.getElementById('pref-home-coords').value = p.home_coords || '';
    document.getElementById('pref-home-zoom').value = p.home_zoom || '';
    document.getElementById('prefs-modal').classList.remove('hidden');
  }

  async function handleSavePrefs(e) {
    e.preventDefault();
    const existingLogo = state.user?.preferences?.company_logo || '';
    const logoFile = document.getElementById('pref-company-logo').files?.[0];
    const company_logo = logoFile ? await resizeImageToDataUrl(logoFile, 420, 0.85) : existingLogo;

    const prefs = {
      display_name: document.getElementById('pref-display-name').value.trim(),
      title: document.getElementById('pref-title').value.trim(),
      company_name: document.getElementById('pref-company').value.trim(),
      company_logo,
      accent: document.getElementById('pref-accent').value,
      glass: document.getElementById('pref-glass').value,
      layout: document.getElementById('pref-layout').value,
      units: document.getElementById('pref-units').value,
      base_layer: document.getElementById('pref-base-layer').value,
      home_coords: document.getElementById('pref-home-coords').value.trim(),
      home_zoom: document.getElementById('pref-home-zoom').value.trim(),
    };
    const email = document.getElementById('pref-email').value.trim();
    const res = await api('/api/auth/preferences', {
      method: 'PUT',
      body: JSON.stringify({ email, preferences: prefs }),
    });
    state.user.email = res.email;
    state.user.preferences = res.preferences;
    updateUserHeader();
    applyUserPreferences(prefs, true);

    document.querySelectorAll('.unit-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.unit === state.settings.units);
    });
    document.getElementById('base-layer-select').value = state.settings.base_layer;
    setBaseLayer(state.settings.base_layer);
    renderFarmLayers();
    document.getElementById('prefs-modal').classList.add('hidden');
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    const current_password = document.getElementById('cpw-current').value;
    const new_password = document.getElementById('cpw-new').value;
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password, new_password }),
      });
      document.getElementById('change-pw-form').reset();
      alert('Your password has been updated.');
    } catch (err) {
      alert(err.message);
    }
  }

  async function openHistoryModal() {
    if (!state.currentFarm) return;
    document.getElementById('history-modal').classList.remove('hidden');
    await Promise.all([loadSnapshotsList(), loadAuditList()]);
  }

  async function loadSnapshotsList() {
    const el = document.getElementById('snapshots-list');
    const snaps = await api(`/api/farms/${state.currentFarm.id}/snapshots`);
    el.innerHTML = '';
    if (snaps.length === 0) {
      el.innerHTML = '<div class="muted-text">No policy snapshots saved yet.</div>';
      return;
    }
    for (const s of snaps) {
      const b = s.bundle || {};
      const featCount = (b.features || []).length;
      const zoneCount = (b.zones || []).length;
      const totalVal = (b.features || []).reduce((acc, x) => acc + (Number(x.insured_value) || 0), 0);
      const row = document.createElement('div');
      row.className = 'layer-item';
      row.innerHTML = `
        <div class="layer-item-left">
          <div>
            <div class="layer-item-title">${escapeHtml(s.label)}</div>
            <div class="layer-item-sub">${new Date(s.created_at).toLocaleString()} · ${escapeHtml(s.created_by_name || '')} · ${zoneCount} zones, ${featCount} assets · ${formatCurrency(totalVal)}</div>
          </div>
        </div>
        <button type="button" class="btn btn-danger-ghost btn-xs">Delete</button>
      `;
      row.querySelector('button').onclick = async () => {
        if (!confirm(`Delete snapshot "${s.label}"?`)) return;
        await api(`/api/snapshots/${s.id}`, { method: 'DELETE' });
        await loadSnapshotsList();
      };
      el.appendChild(row);
    }
  }

  async function loadAuditList() {
    const el = document.getElementById('audit-list');
    const logs = await api(`/api/farms/${state.currentFarm.id}/audit`);
    el.innerHTML = '';
    if (logs.length === 0) {
      el.innerHTML = '<div class="muted-text">No activity recorded yet.</div>';
      return;
    }
    for (const l of logs) {
      const row = document.createElement('div');
      row.className = 'layer-item';
      row.innerHTML = `
        <div class="layer-item-left">
          <div>
            <div class="layer-item-title">${escapeHtml(l.action)}</div>
            <div class="layer-item-sub">${escapeHtml(l.username)} · ${new Date(l.created_at).toLocaleString()}</div>
          </div>
        </div>
      `;
      el.appendChild(row);
    }
  }

  async function handleCreateSnapshot(e) {
    e.preventDefault();
    const label = document.getElementById('snapshot-label').value.trim();
    if (!label) return;
    await api(`/api/farms/${state.currentFarm.id}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    document.getElementById('snapshot-label').value = '';
    await Promise.all([loadSnapshotsList(), loadAuditList()]);
  }

  // --- Comprehensive Reports Engine ---
  let cachedPortfolioBundles = null;
  let activeReportData = null;

  async function openReportsModal() {
    cachedPortfolioBundles = null;
    document.getElementById('reports-modal').classList.remove('hidden');
    await renderActiveReportPreview();
  }

  async function getPortfolioBundles() {
    if (cachedPortfolioBundles) return cachedPortfolioBundles;
    const list = await api('/api/farms');
    cachedPortfolioBundles = await Promise.all(list.map((f) => api(`/api/farms/${f.id}`)));
    return cachedPortfolioBundles;
  }

  async function buildReportData(type) {
    const f = state.currentFarm;
    const feats = f?.features || [];
    const zones = f?.zones || [];
    const buildings = feats.filter((x) => x.feature_type === 'building');
    const silos = feats.filter((x) => x.feature_type === 'silo');
    const structures = [...buildings, ...silos];
    const fields = feats.filter((x) => x.feature_type === 'field');
    const borders = feats.filter((x) => x.feature_type === 'boundary');
    const measures = feats.filter((x) => x.feature_type === 'measure');
    const hazards = feats.filter((x) => x.feature_type === 'hazard');
    const pins = feats.filter((x) => x.feature_type === 'pin');

    if (type === 'portfolio') {
      const bundles = await getPortfolioBundles();
      let totalVal = 0, totalStructSqm = 0, totalFieldSqm = 0, totalZones = 0, totalHazards = 0;
      const byFarmType = new Map();
      const farmRows = [];

      for (const b of bundles) {
        const bf = b.features || [];
        const bz = b.zones || [];
        const bVal = bf.reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
        const bStructSqm = bf.filter((x) => x.feature_type === 'building' || x.feature_type === 'silo').reduce((s, x) => s + (Number(x.area_sqm) || 0), 0);
        const bFieldSqm = bf.filter((x) => x.feature_type === 'field').reduce((s, x) => s + (Number(x.area_sqm) || 0), 0);
        const bHaz = bf.filter((x) => x.feature_type === 'hazard').length;

        totalVal += bVal;
        totalStructSqm += bStructSqm;
        totalFieldSqm += bFieldSqm;
        totalZones += bz.length;
        totalHazards += bHaz;

        const ft = b.farm_type || 'Mixed / Other';
        const cur = byFarmType.get(ft) || { count: 0, val: 0, structSqm: 0, fieldSqm: 0 };
        cur.count += 1; cur.val += bVal; cur.structSqm += bStructSqm; cur.fieldSqm += bFieldSqm;
        byFarmType.set(ft, cur);

        farmRows.push([
          b.work_order_id || '-',
          b.name,
          ft,
          b.policy_number || '-',
          b.insured_name || '-',
          bf.filter((x) => x.feature_type === 'building' || x.feature_type === 'silo').length,
          formatArea(bStructSqm, true),
          bf.filter((x) => x.feature_type === 'field').length,
          formatArea(bFieldSqm),
          bz.length,
          formatCurrency(bVal),
        ]);
      }

      return {
        title: 'Portfolio Rollup Report (All Farms)',
        subtitle: `${bundles.length} Farms in Portfolio`,
        kpis: [
          { label: 'Total Farms', val: bundles.length, sub: `${byFarmType.size} farm types` },
          { label: 'Portfolio Insured Value', val: formatCurrency(totalVal), sub: 'All mapped assets' },
          { label: 'Total Structures Area', val: formatArea(totalStructSqm, true), sub: 'Buildings + Silos' },
          { label: 'Total Farmland', val: formatArea(totalFieldSqm), sub: `${totalZones} UW zones · ${totalHazards} hazards` },
        ],
        sections: [
          {
            heading: 'Breakdown by Farm Type',
            headers: ['Farm Type', 'Farms', 'Structures Area', 'Farmland Area', 'Total Insured Value'],
            rows: Array.from(byFarmType.entries()).map(([ft, d]) => [
              ft, d.count, formatArea(d.structSqm, true), formatArea(d.fieldSqm), formatCurrency(d.val),
            ]),
          },
          {
            heading: 'All Farms Schedule',
            headers: ['Work Order ID', 'Farm Name', 'Type', 'Policy #', 'Insured', 'Structures', 'Struct. Area', 'Fields', 'Field Area', 'Zones', 'Insured Value'],
            rows: farmRows,
          },
        ],
      };
    }

    if (type === 'buildings_silos') {
      const totalSqm = structures.reduce((s, x) => s + (Number(x.area_sqm) || 0), 0);
      const totalVal = structures.reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
      const totalSqft = totalSqm * 10.763910417;
      const avgPerSqft = totalSqft > 0 ? totalVal / totalSqft : 0;

      const byType = new Map();
      for (const s of structures) {
        const k = s.subtype || s.feature_type;
        const cur = byType.get(k) || { count: 0, sqm: 0, val: 0 };
        cur.count += 1; cur.sqm += Number(s.area_sqm) || 0; cur.val += Number(s.insured_value) || 0;
        byType.set(k, cur);
      }

      return {
        title: `${f.name} — Building & Silo Valuation Schedule`,
        subtitle: `Policy #${f.policy_number || 'N/A'} · ${f.farm_type}`,
        kpis: [
          { label: 'Total Structures', val: structures.length, sub: `${buildings.length} buildings · ${silos.length} silos` },
          { label: 'Total Footprint', val: formatArea(totalSqm, true), sub: `${Math.round(totalSqm).toLocaleString()} m²` },
          { label: 'Total Insured Value', val: formatCurrency(totalVal), sub: `Avg $${avgPerSqft.toFixed(2)}/sq ft` },
        ],
        sections: [
          {
            heading: 'Summary by Structure Type',
            headers: ['Structure Type', 'Count', 'Total Area', 'Total Insured Value', 'Avg $/sq ft'],
            rows: Array.from(byType.entries()).map(([k, d]) => {
              const sqft = d.sqm * 10.763910417;
              return [k, d.count, formatArea(d.sqm, true), formatCurrency(d.val), sqft > 0 ? `$${(d.val / sqft).toFixed(2)}` : '-'];
            }),
          },
          {
            heading: 'Detailed Building & Silo Schedule',
            headers: ['Name', 'Kind', 'Type', 'Area', 'Insured Value', '$/sq ft', 'Construction / Updates', 'Heat & Ventilation / Capacity', 'Nearest Water', 'Risk Grade', 'Zone', 'Notes'],
            rows: structures.map((s) => {
              const sqft = (Number(s.area_sqm) || 0) * 10.763910417;
              const val = Number(s.insured_value) || 0;
              const zName = zones.find((z) => z.id === s.zone_id)?.name || 'Unassigned';
              const m = s.metadata || {};
              const updates = [
                m.roof_updated_year ? `Roof:${m.roof_updated_year}` : '',
                m.electrical_updated_year ? `Elec:${m.electrical_updated_year}` : '',
                m.plumbing_updated_year ? `Plumb:${m.plumbing_updated_year}` : '',
              ].filter(Boolean).join(', ');
              const constStr = [s.construction_type, s.roof_type, s.year_built, updates ? `Upd(${updates})` : ''].filter(Boolean).join(' / ') || '-';
              const ventParts = [
                m.heat_source && m.heat_source !== 'None / Unheated' ? `Heat: ${m.heat_source}` : '',
                m.inlet_count || m.inlet_size ? `Inlets: ${m.inlet_count || '?'} (${m.inlet_size || '-'})` : '',
                m.fan_count || m.fan_size ? `Fans: ${m.fan_count || '?'} (${m.fan_size || '-'})` : '',
                m.airflow_cfm ? `CFM: ${m.airflow_cfm}` : '',
                m.flock_size ? `Flock: ${m.flock_size}` : '',
                s.capacity,
                s.silo_height,
              ].filter(Boolean).join(' · ') || '-';
              const nearW = getNearestFireWater(s);
              const waterStr = nearW ? `${formatLength(nearW.distance_m)} (${nearW.pin.name})` : '-';
              const gradeStr = s.feature_type === 'building' ? computeRiskGrade(m.risk_checks) : '-';
              return [
                s.name,
                s.feature_type === 'silo' ? 'Silo/Bin' : 'Building',
                s.subtype || '-',
                formatArea(s.area_sqm, true),
                formatCurrency(val),
                sqft > 0 ? `$${(val / sqft).toFixed(2)}` : '-',
                constStr,
                ventParts,
                waterStr,
                gradeStr,
                zName,
                s.notes || '',
              ];
            }),
          },
        ],
      };
    }

    if (type === 'fields_crops') {
      const totalSqm = fields.reduce((s, x) => s + (Number(x.area_sqm) || 0), 0);
      const totalVal = fields.reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
      const totalAcres = totalSqm / 4046.8564224;
      const byCrop = new Map();
      for (const fl of fields) {
        const k = fl.subtype || 'Other';
        const cur = byCrop.get(k) || { count: 0, sqm: 0, val: 0 };
        cur.count += 1; cur.sqm += Number(fl.area_sqm) || 0; cur.val += Number(fl.insured_value) || 0;
        byCrop.set(k, cur);
      }

      return {
        title: `${f.name} — Crop, Field & Land Acreage Report`,
        subtitle: `Policy #${f.policy_number || 'N/A'} · ${f.farm_type}`,
        kpis: [
          { label: 'Total Fields', val: fields.length, sub: `${borders.length} property borders` },
          { label: 'Total Crop / Land Area', val: formatArea(totalSqm), sub: `${(totalSqm / 10000).toFixed(2)} ha` },
          { label: 'Total Crop Value', val: formatCurrency(totalVal), sub: totalAcres > 0 ? `$${Math.round(totalVal / totalAcres).toLocaleString()}/ac` : '-' },
        ],
        sections: [
          {
            heading: 'Acreage & Value by Crop / Land Use',
            headers: ['Crop / Use', 'Parcels', 'Total Area', '% of Mapped Land', 'Insured Value', 'Value / Acre'],
            rows: Array.from(byCrop.entries()).map(([k, d]) => {
              const ac = d.sqm / 4046.8564224;
              const pct = totalSqm > 0 ? ((d.sqm / totalSqm) * 100).toFixed(1) + '%' : '0%';
              return [k, d.count, formatArea(d.sqm), pct, formatCurrency(d.val), ac > 0 ? formatCurrency(d.val / ac) : '-'];
            }),
          },
          {
            heading: 'Field & Property Border Schedule',
            headers: ['Name', 'Kind', 'Crop / Use', 'Area', 'Perimeter', 'Insured Value', 'Irrigation', 'Zone', 'Notes'],
            rows: [...fields, ...borders].map((fl) => [
              fl.name,
              fl.feature_type,
              fl.subtype || '-',
              formatArea(fl.area_sqm),
              formatLength(fl.perimeter_m),
              formatCurrency(fl.insured_value),
              fl.irrigation || '-',
              zones.find((z) => z.id === fl.zone_id)?.name || 'Unassigned',
              fl.notes || '',
            ]),
          },
        ],
      };
    }

    if (type === 'zones_risk') {
      const totalZoneSqm = zones.reduce((s, z) => s + (Number(z.area_sqm) || 0), 0);
      const totalLimit = zones.reduce((s, z) => s + (Number(z.coverage_limit) || 0), 0);
      const byTier = new Map();
      for (const z of zones) {
        const t = z.risk_tier || 'Low';
        const cur = byTier.get(t) || { count: 0, sqm: 0, limit: 0, ded: 0, assetVal: 0 };
        cur.count += 1; cur.sqm += Number(z.area_sqm) || 0;
        cur.limit += Number(z.coverage_limit) || 0; cur.ded += Number(z.deductible) || 0;
        cur.assetVal += feats.filter((x) => x.zone_id === z.id).reduce((a, b) => a + (Number(b.insured_value) || 0), 0);
        byTier.set(t, cur);
      }

      return {
        title: `${f.name} — Underwriting Zone & Risk Tier Exposure`,
        subtitle: `Policy #${f.policy_number || 'N/A'}`,
        kpis: [
          { label: 'Underwriting Zones', val: zones.length, sub: `${byTier.size} risk tiers` },
          { label: 'Total Zoned Area', val: formatArea(totalZoneSqm), sub: 'Mapped zone footprint' },
          { label: 'Total Coverage Limits', val: formatCurrency(totalLimit), sub: 'Sum across zones' },
        ],
        sections: [
          {
            heading: 'Exposure by Risk Tier',
            headers: ['Risk Tier', 'Zones', 'Total Area', 'Assigned Asset Value', 'Coverage Limit', 'Total Deductibles'],
            rows: Array.from(byTier.entries()).map(([t, d]) => [
              t, d.count, formatArea(d.sqm), formatCurrency(d.assetVal), formatCurrency(d.limit), formatCurrency(d.ded),
            ]),
          },
          {
            heading: 'Underwriting Zones Schedule',
            headers: ['Zone Name', 'Zone Type', 'Risk Tier', 'Area', 'Perimeter', 'Assigned Assets ($)', 'Coverage Limit', 'Deductible', 'Notes'],
            rows: zones.map((z) => {
              const assigned = feats.filter((x) => x.zone_id === z.id);
              const assignedVal = assigned.reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
              return [
                z.name, z.zone_type, z.risk_tier, formatArea(z.area_sqm), formatLength(z.perimeter_m),
                `${assigned.length} (${formatCurrency(assignedVal)})`, formatCurrency(z.coverage_limit), formatCurrency(z.deductible), z.notes || '',
              ];
            }),
          },
        ],
      };
    }

    if (type === 'hazard_audit') {
      let exposedStructIds = new Set();
      const hazardRows = hazards.map((h) => {
        const bufM = Number(h.geojson?.properties?.buffer_m ?? 30.48);
        const hits = getHazardExposures(h);
        hits.forEach((x) => exposedStructIds.add(x.id));
        const hitVal = hits.reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
        return [
          h.name,
          h.subtype,
          formatLength(bufM),
          hits.length ? hits.map((x) => x.name).join(', ') : 'None',
          formatCurrency(hitVal),
          h.notes || '',
        ];
      });
      const exposedTotalVal = structures.filter((x) => exposedStructIds.has(x.id)).reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
      const shortMeasures = measures.filter((m) => (Number(m.perimeter_m) || 0) < 15.24); // < 50 ft

      return {
        title: `${f.name} — Fire, Hazard Buffer & Separation Audit`,
        subtitle: `Policy #${f.policy_number || 'N/A'}`,
        kpis: [
          { label: 'Hazards Mapped', val: hazards.length, sub: `${exposedStructIds.size} structures in buffers` },
          { label: 'Exposed Asset Value', val: formatCurrency(exposedTotalVal), sub: 'Inside hazard buffer rings' },
          { label: 'Distance Lines', val: measures.length, sub: `${shortMeasures.length} under 50 ft` },
          { label: 'Site Access / Utility Pins', val: pins.length, sub: 'Gates, water, shutoffs' },
        ],
        sections: [
          {
            heading: 'Hazard Markers & Buffer Exposure',
            headers: ['Hazard Name', 'Type', 'Buffer Radius', 'Intersecting Structures', 'Exposed Value', 'Notes'],
            rows: hazardRows.length ? hazardRows : [['No hazards mapped', '-', '-', '-', '-', '-']],
          },
          {
            heading: 'Structure-to-Structure Distance Measurements',
            headers: ['Label', 'Category', 'Measured Distance', '50 ft Separation Flag', 'Notes'],
            rows: measures.length
              ? measures.map((m) => [
                  m.name, m.subtype, formatLength(m.perimeter_m),
                  (Number(m.perimeter_m) || 0) < 15.24 ? '⚠ Under 50 ft' : 'OK',
                  m.notes || '',
                ])
              : [['No distance lines measured', '-', '-', '-', '-']],
          },
          {
            heading: 'Site Access, Water & Utility Pins',
            headers: ['Pin Name', 'Category', 'Coordinates (Lat, Lng)', 'Notes'],
            rows: pins.length
              ? pins.map((p) => {
                  const c = p.geojson?.geometry?.coordinates || [0, 0];
                  return [p.name, p.subtype, `${Number(c[1]).toFixed(5)}, ${Number(c[0]).toFixed(5)}`, p.notes || ''];
                })
              : [['No site pins placed', '-', '-', '-']],
          },
        ],
      };
    }

    // Default: 'farm_exec' (Executive Underwriting Summary for Current Farm)
    const structSqm = structures.reduce((s, x) => s + (Number(x.area_sqm) || 0), 0);
    const fieldSqm = fields.reduce((s, x) => s + (Number(x.area_sqm) || 0), 0);
    const totalVal = feats.reduce((s, x) => s + (Number(x.insured_value) || 0), 0);
    const totalZoneLimit = zones.reduce((s, z) => s + (Number(z.coverage_limit) || 0), 0);
    const exposedSet = new Set();
    hazards.forEach((h) => getHazardExposures(h).forEach((x) => exposedSet.add(x.id)));

    return {
      title: `${f.name} — Executive Underwriting Summary`,
      subtitle: `Work Order: ${f.work_order_id || 'N/A'} · Farm Type: ${f.farm_type} · Policy #${f.policy_number || 'N/A'} · Insured: ${f.insured_name || 'N/A'} · ${f.address || ''}`,
      kpis: [
        { label: 'Total Insured Value', val: formatCurrency(totalVal), sub: `${structures.length} structures · ${fields.length} fields` },
        { label: 'Buildings & Silos', val: formatArea(structSqm, true), sub: formatCurrency(structures.reduce((s, x) => s + (Number(x.insured_value) || 0), 0)) },
        { label: 'Farmland Area', val: formatArea(fieldSqm), sub: formatCurrency(fields.reduce((s, x) => s + (Number(x.insured_value) || 0), 0)) },
        { label: 'UW Zones / Limits', val: `${zones.length} Zones`, sub: formatCurrency(totalZoneLimit) },
        { label: 'Hazard Exposures', val: `${exposedSet.size} Flagged`, sub: `${hazards.length} hazards · ${measures.length} lines` },
      ],
      sections: [
        {
          heading: 'Asset & Coverage Rollup',
          headers: ['Category', 'Count', 'Total Area / Length', 'Total Insured Value / Limit'],
          rows: [
            ['Buildings', buildings.length, formatArea(buildings.reduce((s, x) => s + (Number(x.area_sqm) || 0), 0), true), formatCurrency(buildings.reduce((s, x) => s + (Number(x.insured_value) || 0), 0))],
            ['Silos & Grain Bins', silos.length, formatArea(silos.reduce((s, x) => s + (Number(x.area_sqm) || 0), 0), true), formatCurrency(silos.reduce((s, x) => s + (Number(x.insured_value) || 0), 0))],
            ['Fields & Parcels', fields.length, formatArea(fieldSqm), formatCurrency(fields.reduce((s, x) => s + (Number(x.insured_value) || 0), 0))],
            ['Underwriting Zones', zones.length, formatArea(zones.reduce((s, z) => s + (Number(z.area_sqm) || 0), 0)), formatCurrency(totalZoneLimit)],
            ['Distance Measurements', measures.length, `${measures.length} lines`, '-'],
            ['Hazards & Site Pins', hazards.length + pins.length, `${hazards.length} hazards / ${pins.length} pins`, `${exposedSet.size} exposed structures`],
          ],
        },
        {
          heading: 'Underwriting Zones',
          headers: ['Zone', 'Type', 'Risk Tier', 'Area', 'Limit', 'Deductible'],
          rows: zones.map((z) => [z.name, z.zone_type, z.risk_tier, formatArea(z.area_sqm), formatCurrency(z.coverage_limit), formatCurrency(z.deductible)]),
        },
        {
          heading: 'Structures (Buildings & Silos)',
          headers: ['Name', 'Type', 'Area', 'Insured Value', 'Construction / Capacity', 'Notes'],
          rows: structures.map((s) => [
            s.name, s.subtype, formatArea(s.area_sqm, true), formatCurrency(s.insured_value),
            [s.construction_type, s.roof_type, s.capacity].filter(Boolean).join(' · ') || '-', s.notes || '',
          ]),
        },
      ],
    };
  }

  async function renderActiveReportPreview() {
    const type = document.getElementById('report-type-select').value;
    const kpiEl = document.getElementById('report-preview-kpis');
    const bodyEl = document.getElementById('report-preview-body');
    bodyEl.innerHTML = '<div class="muted-text">Generating report metrics...</div>';
    kpiEl.innerHTML = '';

    const data = await buildReportData(type);
    activeReportData = data;

    kpiEl.innerHTML = data.kpis
      .map(
        (k) => `<div class="rep-kpi-card">
          <div class="rep-kpi-label">${escapeHtml(k.label)}</div>
          <div class="rep-kpi-val">${escapeHtml(String(k.val))}</div>
          <div class="rep-kpi-sub">${escapeHtml(k.sub || '')}</div>
        </div>`
      )
      .join('');

    bodyEl.innerHTML = data.sections
      .map(
        (sec) => `<div>
          <h4>${escapeHtml(sec.heading)}</h4>
          <table class="rep-dark-table">
            <thead><tr>${sec.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
            <tbody>
              ${sec.rows
                .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(String(c ?? ''))}</td>`).join('')}</tr>`)
                .join('')}
            </tbody>
          </table>
        </div>`
      )
      .join('');
  }

  function exportActiveReportCSV() {
    if (!activeReportData) return;
    const rows = [
      [activeReportData.title],
      [activeReportData.subtitle],
      [],
      ['KPI Summary'],
      ...activeReportData.kpis.map((k) => [k.label, k.val, k.sub]),
    ];
    for (const sec of activeReportData.sections) {
      rows.push([], [sec.heading], sec.headers, ...sec.rows);
    }
    const csv = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeReportData.title.replace(/[^a-z0-9]+/gi, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function printActiveReportPDF() {
    if (!activeReportData) return;
    const includeMap = document.getElementById('rep-include-map').checked;
    let imgData = null;
    if (includeMap && map) {
      const mapEl = document.getElementById('map');
      const canvas = await html2canvas(mapEl, { useCORS: true, allowTaint: false, backgroundColor: '#0b0f17', scale: 2 });
      imgData = canvas.toDataURL('image/png');
    }
    document.getElementById('reports-modal').classList.add('hidden');

    const reportEl = document.getElementById('print-report');
    reportEl.innerHTML = `
      <div class="report-toolbar">
        <button type="button" class="btn btn-primary btn-sm" onclick="window.print()">Print / Save as PDF</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-close-rep-print">Close Preview</button>
      </div>
      ${buildReportBrandHeaderHtml()}
      <div class="report-header">
        <div>
          <h1>${escapeHtml(activeReportData.title)}</h1>
          <div class="report-meta">${escapeHtml(activeReportData.subtitle)}</div>
        </div>
        <div class="report-meta">Generated ${new Date().toLocaleDateString()}</div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px">
        ${activeReportData.kpis
          .map(
            (k) => `<div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px">
              <div style="font-size:11px;color:#475569">${escapeHtml(k.label)}</div>
              <div style="font-size:16px;font-weight:700">${escapeHtml(String(k.val))}</div>
              <div style="font-size:11px;color:#2563eb">${escapeHtml(k.sub || '')}</div>
            </div>`
          )
          .join('')}
      </div>
      ${imgData ? `<img src="${imgData}" class="report-map-img" alt="Farm Map Snapshot" />` : ''}
      ${activeReportData.sections
        .map(
          (sec) => `<h3>${escapeHtml(sec.heading)}</h3>
            <table class="report-table">
              <thead><tr>${sec.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
              <tbody>${sec.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(String(c ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>`
        )
        .join('')}
    `;
    reportEl.classList.remove('hidden');
    document.getElementById('btn-close-rep-print').onclick = () => reportEl.classList.add('hidden');
  }

  async function openShareModal() {
    if (!state.currentFarm) return;
    document.getElementById('share-modal-title').textContent = `Share — ${state.currentFarm.name}`;
    document.getElementById('share-modal').classList.remove('hidden');
    await loadShareTargetsAndList();
  }

  async function loadShareTargetsAndList() {
    const userSel = document.getElementById('share-user-select');
    const listEl = document.getElementById('share-list');
    const [targets, shares] = await Promise.all([
      api('/api/users/share-targets'),
      api(`/api/farms/${state.currentFarm.id}/shares`),
    ]);

    userSel.innerHTML = '';
    if (targets.length === 0) {
      userSel.innerHTML = '<option value="">No other users available</option>';
    } else {
      for (const u of targets) {
        const opt = document.createElement('option');
        opt.value = u.id;
        opt.textContent = `${u.username} (${u.role})`;
        userSel.appendChild(opt);
      }
    }

    listEl.innerHTML = '';
    if (shares.length === 0) {
      listEl.innerHTML = '<div class="muted-text">Not shared with anyone yet (private to you).</div>';
      return;
    }
    for (const s of shares) {
      const row = document.createElement('div');
      row.className = 'layer-item';
      row.innerHTML = `
        <div class="layer-item-left">
          <div>
            <div class="layer-item-title">${escapeHtml(s.username)}</div>
            <div class="layer-item-sub">${s.permission === 'edit' ? 'Can Edit' : 'View Only'}</div>
          </div>
        </div>
        <button type="button" class="btn btn-danger-ghost btn-xs">Revoke</button>
      `;
      row.querySelector('button').onclick = async () => {
        await api(`/api/farms/${state.currentFarm.id}/shares/${s.id}`, { method: 'DELETE' });
        await loadShareTargetsAndList();
      };
      listEl.appendChild(row);
    }
  }

  async function handleShareFarm(e) {
    e.preventDefault();
    const userId = document.getElementById('share-user-select').value;
    const perm = document.getElementById('share-perm-select').value;
    if (!userId) return;
    await api(`/api/farms/${state.currentFarm.id}/shares`, {
      method: 'POST',
      body: JSON.stringify({ user_id: userId, permission: perm }),
    });
    await loadShareTargetsAndList();
  }

  // --- GPS Locate Me & KML/GeoJSON Import ---
  let gpsWatchId = null;
  let gpsMarker = null;
  let gpsCircle = null;

  function toggleLocateMe() {
    const btn = document.getElementById('btn-locate-me');
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by your browser.');
      return;
    }
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      if (gpsMarker) map.removeLayer(gpsMarker);
      if (gpsCircle) map.removeLayer(gpsCircle);
      gpsMarker = null;
      gpsCircle = null;
      btn.classList.remove('active');
      return;
    }
    btn.classList.add('active');
    let firstFix = true;
    gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        const ll = [latitude, longitude];
        if (!gpsMarker) {
          gpsMarker = L.circleMarker(ll, { radius: 8, color: '#ffffff', weight: 2, fillColor: '#3b82f6', fillOpacity: 1 }).addTo(map);
          gpsCircle = L.circle(ll, { radius: accuracy, color: '#3b82f6', weight: 1, fillOpacity: 0.12 }).addTo(map);
        } else {
          gpsMarker.setLatLng(ll);
          gpsCircle.setLatLng(ll).setRadius(accuracy);
        }
        if (firstFix) {
          map.setView(ll, Math.max(map.getZoom(), 18));
          firstFix = false;
        }
      },
      (err) => {
        alert('Could not get GPS location: ' + err.message);
        btn.classList.remove('active');
        gpsWatchId = null;
      },
      { enableHighAccuracy: true, maximumAge: 5000 }
    );
  }

  function parseKmlToGeoJson(kmlText) {
    const doc = new DOMParser().parseFromString(kmlText, 'text/xml');
    const placemarks = Array.from(doc.getElementsByTagName('Placemark'));
    const features = [];
    for (const pm of placemarks) {
      const name = pm.getElementsByTagName('name')[0]?.textContent?.trim() || 'Imported Parcel';
      const polys = Array.from(pm.getElementsByTagName('Polygon'));
      for (const poly of polys) {
        const coordText = poly.getElementsByTagName('coordinates')[0]?.textContent?.trim();
        if (!coordText) continue;
        const ring = coordText
          .split(/\s+/)
          .map((pt) => pt.split(',').map(Number))
          .filter((p) => p.length >= 2 && !isNaN(p[0]) && !isNaN(p[1]))
          .map((p) => [p[0], p[1]]);
        if (ring.length < 3) continue;
        const first = ring[0], last = ring[ring.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
        features.push({
          type: 'Feature',
          properties: { name },
          geometry: { type: 'Polygon', coordinates: [ring] },
        });
      }
    }
    return { type: 'FeatureCollection', features };
  }

  async function handleImportSubmit(e) {
    e.preventDefault();
    if (!state.currentFarm) return;
    const file = document.getElementById('import-file').files?.[0];
    const targetType = document.getElementById('import-target-type').value;
    if (!file) return;

    const text = await file.text();
    let fc;
    try {
      fc = file.name.toLowerCase().endsWith('.kml') ? parseKmlToGeoJson(text) : JSON.parse(text);
    } catch (err) {
      alert('Invalid KML or GeoJSON file: ' + err.message);
      return;
    }
    const items = fc.type === 'FeatureCollection' ? (fc.features || []) : fc.type === 'Feature' ? [fc] : [];
    const polys = items.filter((g) => g?.geometry?.type === 'Polygon' || g?.geometry?.type === 'MultiPolygon');
    if (polys.length === 0) {
      alert('No polygon boundaries found in that file.');
      return;
    }

    let imported = 0;
    for (const g of polys) {
      const { area_sqm, perimeter_m } = computeGeoMetrics(g);
      const name = g.properties?.name || g.properties?.Name || `Imported ${targetType} ${imported + 1}`;
      if (targetType === 'zone') {
        const created = await api(`/api/farms/${state.currentFarm.id}/zones`, {
          method: 'POST',
          body: JSON.stringify({ name, geojson: g, area_sqm, perimeter_m, color: '#f59e0b' }),
        });
        state.currentFarm.zones.push(created);
      } else {
        const colorMap = { field: '#22c55e', boundary: '#a855f7', building: '#3b82f6' };
        const created = await api(`/api/farms/${state.currentFarm.id}/features`, {
          method: 'POST',
          body: JSON.stringify({
            feature_type: targetType,
            name,
            subtype: targetType === 'field' ? 'Other' : targetType === 'boundary' ? 'Perimeter' : 'Barn',
            color: colorMap[targetType] || '#22c55e',
            geojson: g,
            area_sqm,
            perimeter_m,
          }),
        });
        state.currentFarm.features.push(created);
      }
      imported += 1;
    }

    document.getElementById('import-modal').classList.add('hidden');
    document.getElementById('import-form').reset();
    renderFarmLayers();
    if (polys[0]) {
      const b = L.geoJSON(polys[0]).getBounds();
      if (b.isValid()) map.fitBounds(b, { padding: [40, 40], maxZoom: 18 });
    }
    alert(`Imported ${imported} polygon(s) into ${state.currentFarm.name}.`);
  }

  function buildReportBrandHeaderHtml() {
    const p = state.user?.preferences || {};
    const comp = p.company_name || '';
    const logo = p.company_logo || '';
    const prep = [p.display_name || state.user?.username || '', p.title || ''].filter(Boolean).join(' · ');
    if (!comp && !logo && !prep) return '';
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid #cbd5e1">
        <div style="display:flex;align-items:center;gap:12px">
          ${logo ? `<img src="${logo}" style="max-height:46px;max-width:160px;object-fit:contain" />` : ''}
          ${comp ? `<div style="font-size:17px;font-weight:700;color:#0f172a">${escapeHtml(comp)}</div>` : ''}
        </div>
        ${prep ? `<div style="font-size:12px;color:#475569">Prepared by: <strong>${escapeHtml(prep)}</strong></div>` : ''}
      </div>
    `;
  }

  // --- Boot ---
  async function init() {
    bindEvents();

    const me = await api('/api/auth/me');
    if (!me.authenticated) {
      showAuthOverlay(me.has_users ? 'login' : 'setup');
      return;
    }
    state.user = me.user;
    updateUserHeader();
    await loadProtectedApp();
  }

  init().catch((err) => {
    console.error('Failed to initialize AgriShield GIS:', err);
    alert('Failed to initialize AgriShield GIS: ' + err.message);
  });
})();

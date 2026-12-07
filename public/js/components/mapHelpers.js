import { escapeHtml } from '../core/utils.js';

export const createEmployeeIcon = (empleado, fecha, hora, presence = '') =>
  L.divIcon({
    className: `employee-marker ${presence ? `presence-${presence}` : ''}`,
    html: `
      <div class="employee-marker-wrap">
        <div class="employee-label">
          ${escapeHtml(empleado)}
          <small>${escapeHtml(fecha)} · ${escapeHtml(hora)}</small>
        </div>
        <div class="employee-pin">
          <i class="fa-solid fa-user-location" aria-hidden="true"></i>
        </div>
      </div>
    `,
    iconSize: [29, 29],
    iconAnchor: [15, 29],
  });

export const createRouteIcon = (hora) =>
  L.divIcon({
    className: 'route-marker',
    html: `
      <div class="route-marker-wrap">
        <div class="route-marker-label">${escapeHtml(hora)}</div>
        <div class="route-marker-pin"></div>
      </div>
    `,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });

export const createRoutePolyline = (latLngs) => {
  if (!latLngs || latLngs.length < 2) {
    return null;
  }

  return L.polyline(latLngs, {
    color: '#dc2626',
    weight: 4,
    opacity: 0.9,
    lineJoin: 'round',
    lineCap: 'round',
  });
};

export const bindRouteMarkerToggle = (marker, layerGroup, map) => {
  const closeAllRouteLabels = () => {
    layerGroup?.eachLayer((layer) => {
      layer.getElement?.()
        ?.querySelector('.route-marker-wrap')
        ?.classList.remove('is-open');
    });
  };

  marker.on('click', (event) => {
    L.DomEvent.stopPropagation(event);

    const wrap = marker.getElement()?.querySelector('.route-marker-wrap');
    if (!wrap) {
      return;
    }

    const wasOpen = wrap.classList.contains('is-open');
    closeAllRouteLabels();

    if (!wasOpen) {
      wrap.classList.add('is-open');
    }
  });

  if (map && !map._routeLabelCloseBound) {
    map.on('click', closeAllRouteLabels);
    map._routeLabelCloseBound = true;
  }

  return closeAllRouteLabels;
};

/* ---------- Mapa base (teselas) ----------
 * La configuracion viene del servidor en /config/map.js (window.SALES_TRACK_MAP),
 * que se arma con las variables TILE_PROVIDER / TILE_URL / TILE_FALLBACK_*.
 * Por defecto: OpenStreetMap, con Esri World Street Map como alternativa automatica.
 *
 * OSM responde HTTP 200 (no un error) con una imagen "403 Access blocked" cuando la peticion
 * llega sin Referer. Por eso no basta con el evento tileerror: se compara cada tesela cargada
 * con la "huella" de esa imagen de bloqueo y, si coincide, se cambia al mapa alternativo.
 */
const DEFAULT_MAP_CONFIG = {
  primary: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    subdomains: 'abc',
    maxZoom: 19,
  },
  fallback: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution:
      'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom, 2012',
    subdomains: 'abc',
    maxZoom: 19,
  },
};

// Huella (16x16 en grises, normalizada) de la imagen "403 Access blocked" de OpenStreetMap.
const OSM_BLOCKED_SIGNATURE = [
  28, 33, 19, 13, 12, 26, 37, 37, 37, 37, 37, 37, 23, 7, 3, 37,
  -91, 1, -2, -32, -16, -18, 37, 37, 37, 37, 37, 26, -67, -78, -49, 37,
  -18, -18, -8, -68, -29, 2, 37, 37, 37, 37, 37, 37, 35, 33, 32, 37,
  -91, 1, -69, -65, -21, 15, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37,
  -18, -18, 34, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37,
  -91, 1, -127, -67, -98, -100, -108, -52, -127, -95, -60, -125, -112, -81, 37, 37,
  -18, -18, 29, 28, 28, 23, 24, 33, 26, 28, 29, 28, 26, 28, 37, 37,
  -91, 1, -5, -1, 15, 17, 1, 6, -10, -10, 2, 2, -2, 13, -8, 24,
  -18, -18, -25, -14, 13, 6, -1, 7, 3, -12, -2, -6, -30, 19, -6, 23,
  -91, 1, -50, -20, -24, -59, -55, -11, -52, -41, -42, -2, -14, 37, 37, 37,
  -18, -18, -23, -27, -16, -38, -14, -20, -36, -36, -12, 4, 37, 37, 37, 37,
  -91, 1, 10, -11, 13, -5, 12, 8, 15, 6, 6, 13, 32, 32, 33, 37,
  -18, -18, -27, -30, -32, -32, -38, -5, -25, -8, -30, -20, -36, -29, 6, 37,
  -91, 1, -52, -45, -10, -24, -47, -28, -18, -46, -37, -65, -47, -40, -42, -29,
  -18, -18, 37, 29, 32, 32, 37, 37, 37, 37, 32, 37, 37, 37, 37, 37,
  37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37,
];

let signatureCanvas = null;

/** Correlacion (-1 a 1) entre la tesela y la imagen de bloqueo de OSM. null si no se puede leer. */
const blockedSimilarity = (img) => {
  try {
    if (!signatureCanvas) {
      signatureCanvas = document.createElement('canvas');
      signatureCanvas.width = 16;
      signatureCanvas.height = 16;
    }
    const ctx = signatureCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    const gray = [];
    for (let i = 0; i < data.length; i += 4) {
      gray.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
    const mean = gray.reduce((a, b) => a + b, 0) / gray.length;
    const sd = Math.sqrt(gray.reduce((a, b) => a + (b - mean) ** 2, 0) / gray.length) || 1;
    const normalized = gray.map((v) => (v - mean) / sd);

    const ref = OSM_BLOCKED_SIGNATURE;
    const refMean = ref.reduce((a, b) => a + b, 0) / ref.length;
    const refSd = Math.sqrt(ref.reduce((a, b) => a + (b - refMean) ** 2, 0) / ref.length) || 1;
    let sum = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      sum += normalized[i] * ((ref[i] - refMean) / refSd);
    }
    return sum / normalized.length;
  } catch {
    // Lienzo "contaminado" (sin CORS) u otro problema: no se puede analizar.
    return null;
  }
};

// Servidores de teselas que sabemos que responden Access-Control-Allow-Origin: * (permite leer los pixeles).
const CORS_TILE_HOSTS = [/(^|\.)tile\.openstreetmap\.org$/i, /(^|\.)arcgisonline\.com$/i];

const supportsCors = (url) => {
  try {
    const host = new URL(url.replace('{s}.', '')).hostname;
    return CORS_TILE_HOSTS.some((pattern) => pattern.test(host));
  } catch {
    return false;
  }
};

const createTileLayer = (config, { allowCors = true } = {}) => {
  const options = {
    maxZoom: config.maxZoom || 19,
    attribution: config.attribution || '',
    subdomains: config.subdomains || 'abc',
    // OSM bloquea las teselas que llegan sin Referer: pedir siempre que se envie el origen.
    referrerPolicy: 'strict-origin-when-cross-origin',
  };
  // Modo CORS solo en servidores conocidos, para poder reconocer la imagen de bloqueo de OSM.
  if (allowCors && supportsCors(config.url)) {
    options.crossOrigin = 'anonymous';
  }
  return L.tileLayer(config.url, options);
};

const addBaseLayer = (map) => {
  const config = window.SALES_TRACK_MAP || DEFAULT_MAP_CONFIG;
  const primaryConfig = config.primary || DEFAULT_MAP_CONFIG.primary;
  const fallbackConfig = config.fallback && config.fallback.url !== primaryConfig.url ? config.fallback : null;

  let current = null;
  let switched = false;
  let corsDisabled = false;

  const watch = (layer, layerConfig, isPrimary, allowCors) => {
    let errors = 0;
    let checked = 0;

    const retryWithoutCors = () => {
      corsDisabled = true;
      map.removeLayer(layer);
      const plain = createTileLayer(layerConfig, { allowCors: false }).addTo(map);
      current = plain;
      watch(plain, layerConfig, isPrimary, false);
    };

    const switchToFallback = (reason) => {
      if (switched || !fallbackConfig) {
        return;
      }
      switched = true;
      map.removeLayer(layer);
      const next = createTileLayer(fallbackConfig).addTo(map);
      current = next;
      console.warn(`Mapa base principal no disponible (${reason}); se usa el mapa alternativo.`);
      watch(next, fallbackConfig, false, true);
    };

    layer.on('tileerror', () => {
      errors += 1;
      if (errors < 4) {
        return;
      }
      // Si el servidor no permite CORS, la peticion con crossOrigin falla: reintentar sin CORS.
      if (allowCors && supportsCors(layerConfig.url) && !corsDisabled) {
        retryWithoutCors();
        return;
      }
      if (isPrimary) {
        switchToFallback('errores de carga');
      }
    });

    layer.on('tileload', (event) => {
      errors = 0;
      if (!isPrimary || switched || !fallbackConfig || checked >= 6) {
        return;
      }
      checked += 1;
      const similarity = blockedSimilarity(event.tile);
      if (similarity !== null && similarity >= 0.85) {
        switchToFallback('el proveedor devolvio su imagen de bloqueo');
      }
    });
  };

  current = createTileLayer(primaryConfig).addTo(map);
  watch(current, primaryConfig, true, true);
  return current;
};

export const createMap = (elementId, layerRef) => {
  const map = L.map(elementId, {
    zoomControl: true,
    attributionControl: true,
  }).setView([14.6349, -90.5069], 12);

  addBaseLayer(map);

  layerRef.current = L.layerGroup().addTo(map);

  return map;
};

export const destroyMap = (mapRef, layerRef) => {
  if (mapRef.current) {
    mapRef.current.remove();
    mapRef.current = null;
  }
  layerRef.current = null;
};

export const fitMarkers = (map, bounds) => {
  if (!bounds.length) {
    return;
  }
  if (bounds.length === 1) {
    map.setView(bounds[0], 15);
  } else {
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
  }
  setTimeout(() => map.invalidateSize(), 100);
};

/** Marcador de inicio / fin del recorrido. */
export const createEndpointIcon = (kind, hora) =>
  L.divIcon({
    className: 'route-endpoint',
    html: `
      <div class="route-endpoint-wrap route-endpoint-${kind}">
        <div class="route-endpoint-label">${kind === 'start' ? 'Inicio' : 'Fin'} · ${escapeHtml(hora)}</div>
        <div class="route-endpoint-pin"><i class="fa-solid ${kind === 'start' ? 'fa-play' : 'fa-flag-checkered'}"></i></div>
      </div>
    `,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });

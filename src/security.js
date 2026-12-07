const crypto = require('crypto');

/* ---------- Encabezados basicos de seguridad ---------- */
const securityHeaders = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // OSM exige que las peticiones de teselas lleven Referer (el origen). 'same-origin' lo quitaba
  // en peticiones a otros dominios y OSM respondia con su imagen "403 Access blocked".
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  applyCsp(res);
  next();
};

/* ---------- Mapas base (Leaflet) ---------- */
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const CARTO_ATTRIBUTION = `${OSM_ATTRIBUTION} &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>`;
const ESRI_ATTRIBUTION =
  'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom, 2012';

const MAP_PRESETS = {
  osm: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: OSM_ATTRIBUTION,
    subdomains: 'abc',
    maxZoom: 19,
  },
  // CARTO exige una clave desde el 25-sep-2026: usar con TILE_API_KEY (se agrega ?key=...).
  carto: {
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: CARTO_ATTRIBUTION,
    subdomains: 'abcd',
    maxZoom: 20,
  },
  // Esri World Street Map: no pide clave para este uso basico. OJO: el orden es {z}/{y}/{x}.
  esri: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: ESRI_ATTRIBUTION,
    subdomains: 'abc',
    maxZoom: 19,
  },
};

const tileOrigin = (url) => {
  try {
    // {s} es un subdominio; se quita para obtener el host base.
    return new URL(url.replace('{s}.', '')).origin;
  } catch {
    return null;
  }
};

const withApiKey = (url, key) => {
  if (!key || /[?&]key=/.test(url)) {
    return url;
  }
  return `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
};

/**
 * Configuracion del mapa que usa el panel (window.SALES_TRACK_MAP).
 * TILE_PROVIDER: osm (por defecto) | esri | carto (carto necesita TILE_API_KEY).
 * TILE_URL / TILE_ATTRIBUTION / TILE_SUBDOMAINS / TILE_MAX_ZOOM sobrescriben el proveedor elegido.
 * TILE_API_KEY: clave que se agrega como ?key= a la URL principal (p. ej. CARTO).
 * TILE_FALLBACK_PROVIDER: osm | esri | carto. Mapa alternativo si el principal falla o OSM
 *   devuelve su imagen "Access blocked". Por defecto "esri" cuando el principal es OSM; "none" lo desactiva.
 * TILE_FALLBACK_URL / TILE_FALLBACK_ATTRIBUTION / TILE_FALLBACK_API_KEY: alternativa personalizada.
 */
const getMapConfig = () => {
  const env = process.env;
  const providerName = String(env.TILE_PROVIDER || 'osm').trim().toLowerCase();
  const preset = MAP_PRESETS[providerName] || MAP_PRESETS.osm;

  const primary = {
    url: withApiKey((env.TILE_URL || '').trim() || preset.url, (env.TILE_API_KEY || '').trim()),
    attribution: (env.TILE_ATTRIBUTION || '').trim() || preset.attribution,
    subdomains: (env.TILE_SUBDOMAINS || '').trim() || preset.subdomains,
    maxZoom: envInt('TILE_MAX_ZOOM', preset.maxZoom),
  };

  let fallback = null;
  const fallbackUrl = (env.TILE_FALLBACK_URL || '').trim();
  const fallbackProvider = String(env.TILE_FALLBACK_PROVIDER || '').trim().toLowerCase();

  if (fallbackProvider === 'none' || fallbackUrl.toLowerCase() === 'none') {
    fallback = null;
  } else if (fallbackUrl) {
    fallback = {
      url: withApiKey(fallbackUrl, (env.TILE_FALLBACK_API_KEY || '').trim()),
      attribution: (env.TILE_FALLBACK_ATTRIBUTION || '').trim() || OSM_ATTRIBUTION,
      subdomains: (env.TILE_FALLBACK_SUBDOMAINS || '').trim() || 'abc',
      maxZoom: envInt('TILE_FALLBACK_MAX_ZOOM', 19),
    };
  } else {
    const name = fallbackProvider || (primary.url.startsWith(MAP_PRESETS.osm.url) ? 'esri' : 'none');
    const fallbackPreset = MAP_PRESETS[name];
    if (fallbackPreset) {
      fallback = {
        ...fallbackPreset,
        url: withApiKey(fallbackPreset.url, (env.TILE_FALLBACK_API_KEY || '').trim()),
      };
    }
  }

  if (fallback && fallback.url === primary.url) {
    fallback = null;
  }

  return { primary, fallback };
};

/* ---------- Content-Security-Policy ---------- */
/** Origen de una URL de teselas, con comodin si usa subdominios ({s}). */
const tileSources = (layer) => {
  if (!layer) {
    return [];
  }
  const origin = tileOrigin(layer.url);
  if (!origin) {
    return [];
  }
  if (!layer.url.includes('{s}')) {
    return [origin];
  }
  const match = origin.match(/^(https?:\/\/)([^/]+)$/);
  if (!match) {
    return [origin];
  }
  const hostParts = match[2].split('.');
  const base = hostParts.length > 2 ? hostParts.slice(1).join('.') : match[2];
  return [origin, `${match[1]}*.${base}`];
};

const buildCsp = () => {
  const { primary, fallback } = getMapConfig();
  const sources = [...new Set(["'self'", 'data:', 'blob:', 'https://unpkg.com', ...tileSources(primary), ...tileSources(fallback)])];

  return [
    "default-src 'self'",
    "script-src 'self' https://cdn.jsdelivr.net https://unpkg.com",
    // Leaflet y SweetAlert2 escriben estilos en linea en los elementos.
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com",
    "font-src 'self' data: https://cdn.jsdelivr.net",
    `img-src ${sources.join(' ')}`,
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
};

const cspDisabled = () =>
  ['off', 'false', '0', 'none'].includes(String(process.env.CSP_ENABLED ?? 'true').trim().toLowerCase());

/** Agrega la CSP a los encabezados de seguridad (se desactiva con CSP_ENABLED=false). */
const applyCsp = (res) => {
  if (!cspDisabled()) {
    res.setHeader('Content-Security-Policy', buildCsp());
  }
};

/* ---------- Rate limit en memoria (ventana fija por IP) ---------- */
const buckets = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}, 60 * 1000).unref();

/**
 * @param {{name: string, windowMs: number, max: number, message?: string}} options
 * max <= 0 desactiva el limite.
 */
const rateLimit = ({ name, windowMs, max, message }) => (req, res, next) => {
  if (!max || max <= 0) {
    return next();
  }

  const key = `${name}:${req.ip}`;
  const now = Date.now();
  let bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }

  bucket.count += 1;

  if (bucket.count > max) {
    res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
    return res.status(429).json({
      message: message || 'Demasiadas solicitudes. Intente de nuevo en un momento.',
    });
  }

  return next();
};

const envInt = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
};

/* ---------- Token de dispositivo (HMAC, sin cambios en la BD) ---------- */
const getDeviceTokenSecret = () => {
  if (process.env.DEVICE_TOKEN_SECRET) {
    return process.env.DEVICE_TOKEN_SECRET;
  }

  if (process.env.JWT_SECRET) {
    // Derivado de JWT_SECRET para que funcione sin configurar nada nuevo.
    return crypto.createHmac('sha256', process.env.JWT_SECRET).update('device-token-v1').digest('hex');
  }

  return null;
};

const normalizeCodigo = (codigo) => String(codigo ?? '').trim().toUpperCase();

const signDeviceToken = (codigo) => {
  const secret = getDeviceTokenSecret();
  const normalized = normalizeCodigo(codigo);
  if (!secret || !normalized) {
    return null;
  }

  return crypto.createHmac('sha256', secret).update(`v1:${normalized}`).digest('base64url');
};

const isValidDeviceToken = (codigo, token) => {
  const expected = signDeviceToken(codigo);
  const received = String(token ?? '').trim();

  if (!expected || !received) {
    return false;
  }

  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const isDeviceTokenRequired = () =>
  String(process.env.REQUIRE_DEVICE_TOKEN ?? 'false').trim().toLowerCase() === 'true';

/**
 * Revisa el token del encabezado X-Device-Token para los codigos dados.
 * Devuelve null si se acepta, o un mensaje de error si se rechaza.
 * Con REQUIRE_DEVICE_TOKEN=false (por defecto) siempre acepta (solo registra advertencias).
 */
const checkDeviceToken = (req, codigos) => {
  const token = req.get('x-device-token');
  const unique = [...new Set(codigos.map(normalizeCodigo))];
  const valid = Boolean(token) && unique.every((codigo) => isValidDeviceToken(codigo, token));

  if (valid) {
    req.deviceTokenValid = true;
    return null;
  }

  if (!isDeviceTokenRequired()) {
    if (token) {
      console.warn('Token de dispositivo invalido (aceptado, REQUIRE_DEVICE_TOKEN=false):', unique.join(','));
    }
    return null;
  }

  return token
    ? 'Token de dispositivo invalido. Vuelva a verificar el empleado en la app.'
    : 'Token de dispositivo requerido. Actualice la app SALES TRACK.';
};

/* ---------- Basic auth para paginas HTML de administracion ---------- */
const adminBasicAuth = (req, res, next) => {
  const user = process.env.ADMIN_USER;
  const password = process.env.ADMIN_PASSWORD;

  if (!user || !password) {
    return res.status(404).send('No encontrado');
  }

  const header = req.get('authorization') || '';
  const [scheme, encoded] = header.split(' ');

  if (scheme === 'Basic' && encoded) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const index = decoded.indexOf(':');
    const givenUser = decoded.slice(0, index);
    const givenPassword = decoded.slice(index + 1);
    const ok =
      index > 0 &&
      safeEqual(givenUser, user) &&
      safeEqual(givenPassword, password);

    if (ok) {
      return next();
    }
  }

  res.setHeader('WWW-Authenticate', 'Basic realm="SALES TRACK admin", charset="UTF-8"');
  return res.status(401).send('Autenticacion requerida');
};

const safeEqual = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};

module.exports = {
  securityHeaders,
  getMapConfig,
  applyCsp,
  rateLimit,
  envInt,
  signDeviceToken,
  isValidDeviceToken,
  isDeviceTokenRequired,
  checkDeviceToken,
  adminBasicAuth,
};

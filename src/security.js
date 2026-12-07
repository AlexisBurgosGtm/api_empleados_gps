const crypto = require('crypto');

/* ---------- Encabezados basicos de seguridad ---------- */
const securityHeaders = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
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
  rateLimit,
  envInt,
  signDeviceToken,
  isValidDeviceToken,
  isDeviceTokenRequired,
  checkDeviceToken,
  adminBasicAuth,
};

export const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const getTodayInputValue = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

export const formatFechaDisplay = (fecha) => {
  const [year, month, day] = String(fecha ?? '').split('-');
  if (!year || !month || !day) {
    return fecha;
  }
  return `${day}/${month}/${year}`;
};

export const parseJsonResponse = async (response) => {
  const text = await response.text();
  if (!text.trim()) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Respuesta invalida del servidor');
  }
};

/** Minutos transcurridos desde fecha (YYYY-MM-DD) + hora (HH:MM) en hora local del navegador. */
export const minutesSince = (fecha, hora) => {
  if (!fecha || !hora) {
    return null;
  }
  const [y, m, d] = String(fecha).split('-').map(Number);
  const [hh, mm] = String(hora).split(':').map(Number);
  if (!y || !m || !d || Number.isNaN(hh) || Number.isNaN(mm)) {
    return null;
  }
  const then = new Date(y, m - 1, d, hh, mm);
  return Math.floor((Date.now() - then.getTime()) / 60000);
};

/** Estado segun minutos desde el ultimo punto: en linea (<=10), reciente (<=60), inactivo. */
export const presenceFromMinutes = (minutes) => {
  if (minutes === null || minutes === undefined) {
    return { key: 'none', label: 'Sin datos' };
  }
  if (minutes <= 10) {
    return { key: 'online', label: 'En linea' };
  }
  if (minutes <= 60) {
    return { key: 'recent', label: `Hace ${minutes} min` };
  }
  if (minutes < 24 * 60) {
    return { key: 'offline', label: `Hace ${Math.floor(minutes / 60)} h` };
  }
  return { key: 'offline', label: `Hace ${Math.floor(minutes / 1440)} d` };
};

/** Distancia en km entre dos puntos (haversine). */
export const distanceKm = (a, b) => {
  const rad = (v) => (v * Math.PI) / 180;
  const dLat = rad(b.latitud - a.latitud);
  const dLon = rad(b.longitud - a.longitud);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitud)) * Math.cos(rad(b.latitud)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
};

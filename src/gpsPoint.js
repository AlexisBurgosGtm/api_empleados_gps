const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const HORA_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

const normalizeStatus = (value) => {
  const status = String(value ?? 'E').trim().toUpperCase();
  return status === 'F' ? 'F' : 'E';
};

const isValidDate = (fecha) => {
  if (!FECHA_RE.test(fecha)) {
    return false;
  }
  const [y, m, d] = fecha.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && y >= 2000 && y <= 2100
  );
};

/**
 * Valida y normaliza un punto GPS. Acepta exactamente el formato que ya envian
 * las apps 1.0/1.1: { codigo, fecha: 'YYYY-MM-DD', hora: 'HH:MM', latitud, longitud, status? }.
 * Devuelve { point } o { error }.
 */
const parseGpsPoint = (raw) => {
  const codigo = String(raw?.codigo ?? '').trim();
  const fecha = String(raw?.fecha ?? '').trim();
  const horaRaw = String(raw?.hora ?? '').trim();
  const latitud = Number(raw?.latitud);
  const longitud = Number(raw?.longitud);

  if (!codigo || !fecha || !horaRaw || raw?.latitud === undefined || raw?.longitud === undefined) {
    return { error: 'Datos incompletos o invalidos' };
  }

  if (codigo.length > 50) {
    return { error: 'Codigo demasiado largo' };
  }

  if (!isValidDate(fecha)) {
    return { error: 'Fecha invalida (YYYY-MM-DD)' };
  }

  const match = HORA_RE.exec(horaRaw);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    return { error: 'Hora invalida (HH:MM)' };
  }
  const hora = `${match[1].padStart(2, '0')}:${match[2]}`;

  if (
    !Number.isFinite(latitud) ||
    !Number.isFinite(longitud) ||
    Math.abs(latitud) > 90 ||
    Math.abs(longitud) > 180
  ) {
    return { error: 'Coordenadas invalidas' };
  }

  return {
    point: {
      codigo,
      fecha,
      hora,
      latitud,
      longitud,
      status: normalizeStatus(raw?.status),
    },
  };
};

const pointKey = (p) => `${p.codigo.toUpperCase()}|${p.fecha}|${p.hora}|${p.latitud}|${p.longitud}`;

module.exports = { parseGpsPoint, pointKey, normalizeStatus };

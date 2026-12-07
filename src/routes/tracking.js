const express = require('express');
const { sql, getPool } = require('../db');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

const parseFechaQuery = (value) => {
  const fecha = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return null;
  }

  return fecha;
};

const parseHoraQuery = (value, fallback) => {
  const hora = String(value ?? fallback ?? '').trim();
  if (!/^\d{2}:\d{2}$/.test(hora)) {
    return fallback ?? null;
  }

  return hora;
};

router.get('/', authMiddleware, async (req, res) => {
  const empnit = req.user.empnit;
  const fecha = parseFechaQuery(req.query.fecha);

  if (!fecha) {
    return res.status(400).json({ message: 'Fecha invalida o requerida' });
  }

  try {
    const pool = await getPool();
    const result = await pool
      .request()
      .input('empnit', sql.VarChar(50), empnit)
      .input('fecha', sql.Date, fecha)
      .query(`
        WITH ranked AS (
          SELECT
            CODIGO,
            EMPLEADO,
            FECHA,
            HORA,
            LATITUD,
            LONGITUD,
            ROW_NUMBER() OVER (
              PARTITION BY CODIGO
              ORDER BY HORA DESC
            ) AS rn
          FROM data_tracking
          WHERE EMPNIT = @empnit
            AND FECHA = @fecha
            AND LATITUD IS NOT NULL
            AND LONGITUD IS NOT NULL
            AND LATITUD <> 0
        )
        SELECT CODIGO, EMPLEADO, FECHA, HORA, LATITUD, LONGITUD
        FROM ranked
        WHERE rn = 1
        ORDER BY EMPLEADO
      `);

    const empleados = result.recordset.map((row) => ({
      codigo: row.CODIGO,
      empleado: row.EMPLEADO,
      fecha: formatDate(row.FECHA),
      hora: formatTime(row.HORA),
      latitud: Number(row.LATITUD),
      longitud: Number(row.LONGITUD),
    }));

    // Campo nuevo: todos los empleados de la empresa con su ultima ubicacion del dia,
    // cantidad de puntos y ultima vez visto (cualquier fecha). Si falla, el mapa sigue igual.
    let resumen = null;
    try {
      resumen = await loadResumen(pool, empnit, fecha);
    } catch (resumenError) {
      console.error('Error en resumen de tracking:', resumenError);
    }

    return res.json({
      empresa: req.user.empresa,
      empnit: req.user.empnit,
      fecha,
      empleados,
      resumen,
    });
  } catch (error) {
    console.error('Error en tracking:', error);
    return res.status(500).json({ message: 'Error al obtener ubicaciones' });
  }
});

const formatDate = (value) => {
  if (!value) {
    return '';
  }

  if (value instanceof Date) {
    return value.toLocaleDateString('es-GT');
  }

  return String(value);
};

const formatTime = (value) => {
  if (!value) {
    return '';
  }

  if (value instanceof Date) {
    return value.toLocaleTimeString('es-GT', { hour: '2-digit', minute: '2-digit' });
  }

  const text = String(value);
  return text.length >= 5 ? text.slice(0, 5) : text;
};

const loadResumen = async (pool, empnit, fecha) => {
  const result = await pool
    .request()
    .input('empnit', sql.VarChar(50), empnit)
    .input('fecha', sql.Date, fecha)
    .query(`
      SELECT
        RTRIM(LTRIM(e.CODIGO)) AS CODIGO,
        e.EMPLEADO,
        e.TIPO,
        e.HABILITADO,
        dia.HORA AS HORA_DIA,
        dia.LATITUD AS LATITUD_DIA,
        dia.LONGITUD AS LONGITUD_DIA,
        cnt.PUNTOS,
        ult.FECHA AS ULTIMA_FECHA,
        ult.HORA AS ULTIMA_HORA
      FROM EMPLEADOS e
      OUTER APPLY (
        SELECT TOP 1 g.HORA, g.LATITUD, g.LONGITUD
        FROM EMPLEADOS_GPS g
        WHERE g.CODIGO = RTRIM(LTRIM(e.CODIGO))
          AND g.FECHA = @fecha
          AND g.LATITUD IS NOT NULL
          AND g.LATITUD <> 0
        ORDER BY g.HORA DESC, g.ID DESC
      ) dia
      OUTER APPLY (
        SELECT COUNT(*) AS PUNTOS
        FROM EMPLEADOS_GPS g
        WHERE g.CODIGO = RTRIM(LTRIM(e.CODIGO))
          AND g.FECHA = @fecha
          AND g.LATITUD <> 0
      ) cnt
      OUTER APPLY (
        SELECT TOP 1 g.FECHA, g.HORA
        FROM EMPLEADOS_GPS g
        WHERE g.CODIGO = RTRIM(LTRIM(e.CODIGO))
          AND g.LATITUD <> 0
        ORDER BY g.FECHA DESC, g.HORA DESC, g.ID DESC
      ) ult
      WHERE RTRIM(LTRIM(e.EMPNIT)) = @empnit
      ORDER BY e.EMPLEADO
    `);

  return result.recordset.map((row) => ({
    codigo: String(row.CODIGO ?? '').trim(),
    empleado: String(row.EMPLEADO ?? '').trim(),
    tipo: String(row.TIPO ?? '').trim(),
    habilitado: String(row.HABILITADO ?? 'SI').trim().toUpperCase() !== 'NO',
    hora: row.HORA_DIA ? formatTime(row.HORA_DIA) : null,
    latitud: row.LATITUD_DIA === null || row.LATITUD_DIA === undefined ? null : Number(row.LATITUD_DIA),
    longitud: row.LONGITUD_DIA === null || row.LONGITUD_DIA === undefined ? null : Number(row.LONGITUD_DIA),
    puntos: Number(row.PUNTOS ?? 0),
    ultimaFecha: row.ULTIMA_FECHA ? toIsoDate(row.ULTIMA_FECHA) : null,
    ultimaHora: row.ULTIMA_HORA ? formatTime(row.ULTIMA_HORA) : null,
  }));
};

const toIsoDate = (value) => {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
};

const csvCell = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  // Evita inyeccion de formulas en Excel (solo texto, no numeros negativos).
  if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && Number.isNaN(Number(text)))) {
    text = `'${text}`;
  }
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const MAX_EXPORT_DAYS = 31;

/* Exportar CSV: GET /api/tracking/export?desde=YYYY-MM-DD&hasta=YYYY-MM-DD[&codigo=X] (o ?fecha=) */
router.get('/export', authMiddleware, async (req, res) => {
  const empnit = req.user.empnit;
  const desde = parseFechaQuery(req.query.desde ?? req.query.fecha);
  const hasta = parseFechaQuery(req.query.hasta ?? req.query.fecha ?? req.query.desde);
  const codigo = String(req.query.codigo ?? '').trim();

  if (!desde || !hasta) {
    return res.status(400).json({ message: 'Fecha invalida o requerida' });
  }

  if (desde > hasta) {
    return res.status(400).json({ message: 'La fecha inicial debe ser menor o igual a la final' });
  }

  const days = (Date.parse(hasta) - Date.parse(desde)) / 86400000;
  if (days > MAX_EXPORT_DAYS) {
    return res.status(400).json({ message: `Maximo ${MAX_EXPORT_DAYS} dias por exportacion` });
  }

  try {
    const pool = await getPool();
    const request = pool
      .request()
      .input('empnit', sql.VarChar(50), empnit)
      .input('desde', sql.Date, desde)
      .input('hasta', sql.Date, hasta);

    let codigoFilter = '';
    if (codigo) {
      request.input('codigo', sql.VarChar(50), codigo);
      codigoFilter = 'AND RTRIM(LTRIM(e.CODIGO)) = @codigo';
    }

    const result = await request.query(`
      SELECT RTRIM(LTRIM(e.CODIGO)) AS CODIGO, e.EMPLEADO, g.FECHA, g.HORA, g.LATITUD, g.LONGITUD, g.STATUS
      FROM EMPLEADOS_GPS g
      INNER JOIN EMPLEADOS e ON g.CODIGO = RTRIM(LTRIM(e.CODIGO))
      WHERE RTRIM(LTRIM(e.EMPNIT)) = @empnit
        AND g.FECHA BETWEEN @desde AND @hasta
        ${codigoFilter}
      ORDER BY e.EMPLEADO, g.FECHA, g.HORA, g.ID
    `);

    const lines = ['CODIGO,EMPLEADO,FECHA,HORA,LATITUD,LONGITUD,STATUS,MAPA'];
    for (const row of result.recordset) {
      const lat = Number(row.LATITUD);
      const lon = Number(row.LONGITUD);
      const mapa = lat ? `https://maps.google.com/?q=${lat},${lon}` : '';
      lines.push(
        [
          csvCell(row.CODIGO),
          csvCell(String(row.EMPLEADO ?? '').trim()),
          toIsoDate(row.FECHA),
          formatTime(row.HORA),
          lat,
          lon,
          csvCell(row.STATUS ?? ''),
          mapa,
        ].join(','),
      );
    }

    const name = `recorridos_${codigo ? `${codigo.replace(/[^A-Za-z0-9_-]/g, '')}_` : ''}${desde}${hasta !== desde ? `_${hasta}` : ''}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(`\uFEFF${lines.join('\r\n')}\r\n`);
  } catch (error) {
    console.error('Error exportando CSV:', error);
    return res.status(500).json({ message: 'Error al exportar' });
  }
});

router.get('/:codigo', authMiddleware, async (req, res) => {
  const empnit = req.user.empnit;
  const codigo = String(req.params.codigo ?? '').trim();
  const fecha = parseFechaQuery(req.query.fecha);
  const horaInicio = parseHoraQuery(req.query.horaInicio, '00:00');
  const horaFin = parseHoraQuery(req.query.horaFin, '23:59');

  if (!codigo) {
    return res.status(400).json({ message: 'Codigo de empleado requerido' });
  }

  if (!fecha) {
    return res.status(400).json({ message: 'Fecha invalida o requerida' });
  }

  if (!horaInicio || !horaFin) {
    return res.status(400).json({ message: 'Horario invalido' });
  }

  if (horaInicio > horaFin) {
    return res.status(400).json({ message: 'Hora inicio debe ser menor o igual a hora fin' });
  }

  try {
    const pool = await getPool();

    const empleadoResult = await pool
      .request()
      .input('empnit', sql.VarChar(50), empnit)
      .input('codigo', sql.VarChar(50), codigo)
      .query(`
        SELECT CODIGO, EMPLEADO
        FROM EMPLEADOS
        WHERE EMPNIT = @empnit
          AND CODIGO = @codigo
          AND RTRIM(LTRIM(HABILITADO)) = 'SI'
      `);

    const empleado = empleadoResult.recordset[0];

    if (!empleado) {
      return res.status(404).json({ message: 'Empleado no encontrado' });
    }

    const registrosResult = await pool
      .request()
      .input('codigo', sql.VarChar(50), codigo)
      .input('fecha', sql.Date, fecha)
      .input('horaInicio', sql.VarChar(5), horaInicio)
      .input('horaFin', sql.VarChar(5), horaFin)
      .query(`
        SELECT ID, HORA, LATITUD, LONGITUD
        FROM EMPLEADOS_GPS
        WHERE CODIGO = @codigo
          AND FECHA = @fecha
          AND HORA >= @horaInicio
          AND HORA <= @horaFin
        ORDER BY HORA, ID
      `);

    const conUbicacion = [];
    const sinUbicacion = [];

    for (const row of registrosResult.recordset) {
      const latitud = Number(row.LATITUD);
      const item = {
        id: row.ID,
        hora: formatTime(row.HORA),
      };

      if (latitud === 0) {
        sinUbicacion.push(item);
        continue;
      }

      if (Number.isFinite(latitud) && Number.isFinite(Number(row.LONGITUD))) {
        conUbicacion.push({
          ...item,
          latitud,
          longitud: Number(row.LONGITUD),
        });
      }
    }

    return res.json({
      codigo: empleado.CODIGO,
      empleado: empleado.EMPLEADO,
      fecha,
      horaInicio,
      horaFin,
      conUbicacion,
      sinUbicacion,
    });
  } catch (error) {
    console.error('Error en historial:', error);
    return res.status(500).json({ message: 'Error al obtener historial del empleado' });
  }
});

module.exports = router;

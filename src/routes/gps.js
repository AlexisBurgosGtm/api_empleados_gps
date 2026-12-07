const express = require('express');
const { sql, getPool } = require('../db');
const { parseGpsPoint, pointKey } = require('../gpsPoint');
const { checkDeviceToken, envInt } = require('../security');

const router = express.Router();

const MAX_BATCH = Math.min(Math.max(envInt('GPS_BATCH_MAX', 500), 1), 2000);
// SQL Server admite ~2100 parametros por consulta: 6 por punto -> 200 por sentencia.
const ROWS_PER_STATEMENT = 200;

/**
 * Inserta puntos (en orden) omitiendo los que ya existen con el mismo
 * CODIGO + FECHA + HORA + LATITUD + LONGITUD. Devuelve cuantos se insertaron.
 */
const insertPoints = async (requestFactory, points) => {
  let inserted = 0;

  for (let start = 0; start < points.length; start += ROWS_PER_STATEMENT) {
    const chunk = points.slice(start, start + ROWS_PER_STATEMENT);
    const request = requestFactory();
    const values = chunk.map((p, i) => {
      request
        .input(`n${i}`, sql.Int, i)
        .input(`c${i}`, sql.VarChar(50), p.codigo)
        .input(`f${i}`, sql.VarChar(10), p.fecha)
        .input(`h${i}`, sql.VarChar(5), p.hora)
        .input(`la${i}`, sql.Float, p.latitud)
        .input(`lo${i}`, sql.Float, p.longitud)
        .input(`s${i}`, sql.VarChar(1), p.status);
      return `(@n${i}, @c${i}, @f${i}, @h${i}, @la${i}, @lo${i}, @s${i})`;
    });

    const result = await request.query(`
      INSERT INTO EMPLEADOS_GPS (CODIGO, FECHA, HORA, LATITUD, LONGITUD, STATUS)
      SELECT v.c, v.f, v.h, v.la, v.lo, v.s
      FROM (VALUES ${values.join(',\n')}) AS v(n, c, f, h, la, lo, s)
      WHERE NOT EXISTS (
        SELECT 1 FROM EMPLEADOS_GPS g
        WHERE g.CODIGO = v.c
          AND g.FECHA = v.f
          AND g.HORA = v.h
          AND g.LATITUD = v.la
          AND g.LONGITUD = v.lo
      )
      ORDER BY v.n
    `);

    inserted += result.rowsAffected.reduce((sum, n) => sum + n, 0);
  }

  return inserted;
};

/* Un punto por peticion (apps 1.0 / 1.1 / 1.2 como respaldo). Respuesta sin cambios. */
router.post('/', async (req, res) => {
  const { point, error } = parseGpsPoint(req.body);

  if (error) {
    return res.status(400).json({ message: error });
  }

  const tokenError = checkDeviceToken(req, [point.codigo]);
  if (tokenError) {
    return res.status(401).json({ message: tokenError });
  }

  try {
    const pool = await getPool();
    await insertPoints(() => pool.request(), [point]);
    return res.json({ message: 'Datos enviados' });
  } catch (err) {
    console.error('Error en GPS:', err);
    return res.status(500).json({ message: 'Error al guardar ubicacion' });
  }
});

/*
 * Lote de puntos (app 1.2+). Body: { points: [...] } o directamente [...].
 * Responde 200 con { inserted, duplicates, rejected: [{ index, message }] }.
 * Los puntos invalidos se reportan en "rejected" (no se reintentan); 400 solo si todos son invalidos.
 */
router.post('/batch', async (req, res) => {
  const raw = Array.isArray(req.body) ? req.body : req.body?.points;

  if (!Array.isArray(raw) || raw.length === 0) {
    return res.status(400).json({ message: 'Se requiere un arreglo "points" con al menos un punto' });
  }

  if (raw.length > MAX_BATCH) {
    return res.status(413).json({ message: `Maximo ${MAX_BATCH} puntos por lote`, max: MAX_BATCH });
  }

  const valid = [];
  const rejected = [];
  const seen = new Set();
  let duplicatesInBatch = 0;

  raw.forEach((item, index) => {
    const { point, error } = parseGpsPoint(item);
    if (error) {
      rejected.push({ index, message: error });
      return;
    }
    const key = pointKey(point);
    if (seen.has(key)) {
      duplicatesInBatch += 1;
      return;
    }
    seen.add(key);
    valid.push(point);
  });

  if (valid.length === 0 && duplicatesInBatch === 0) {
    return res.status(400).json({ message: 'Ningun punto valido', rejected });
  }

  const tokenError = checkDeviceToken(req, valid.map((p) => p.codigo));
  if (tokenError) {
    return res.status(401).json({ message: tokenError });
  }

  let transaction;
  try {
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    const inserted = await insertPoints(() => new sql.Request(transaction), valid);
    await transaction.commit();

    return res.json({
      message: `${inserted} ubicaciones guardadas`,
      received: raw.length,
      inserted,
      duplicates: valid.length - inserted + duplicatesInBatch,
      rejected,
    });
  } catch (err) {
    console.error('Error en GPS batch:', err);
    if (transaction) {
      try {
        await transaction.rollback();
      } catch {
        // ya revertida
      }
    }
    return res.status(500).json({ message: 'Error al guardar ubicaciones' });
  }
});

module.exports = router;
module.exports.MAX_BATCH = MAX_BATCH;

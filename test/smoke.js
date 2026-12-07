/*
 * Prueba de humo contra una BD LOCAL (nunca produccion).
 * Uso: DB_SERVER=127.0.0.1 DB_USER=sa DB_PASSWORD=... DB_NAME=gps_local JWT_SECRET=x node test/smoke.js
 */
const assert = require('assert');

if (!/^(127\.0\.0\.1|localhost)$/.test(process.env.DB_SERVER || '')) {
  console.error('Por seguridad, la prueba solo corre contra una BD local (DB_SERVER=127.0.0.1).');
  process.exit(1);
}

process.env.DB_ENCRYPT = 'false';
const app = require('../src/index');
const { getPool } = require('../src/db');

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(['OK ', name]);
  } catch (error) {
    results.push(['FAIL', `${name}: ${error.message}`]);
  }
};

(async () => {
  const pool = await getPool();
  await pool.request().batch(`
    DELETE FROM EMPLEADOS_GPS; DELETE FROM EMPLEADOS; DELETE FROM EMPRESAS;
    INSERT INTO EMPRESAS (EMPNIT, EMPRESA, CLAVE, TIPO, HABILITADO) VALUES
      ('E1', 'EMPRESA DEMO', 'clave1', 'ROOT', 'SI'), ('E2', 'OTRA', 'clave2', 'CLIENTE', 'SI');
    INSERT INTO EMPLEADOS (EMPNIT, CODIGO, EMPLEADO, HABILITADO, TIPO) VALUES
      ('E1', 'EMP001', 'Juan Perez', 'SI', 'VENDEDOR'),
      ('E1', 'EMP002', 'Ana Lopez', 'NO', 'VENDEDOR'),
      ('E1', 'EMP003', 'Sin Puntos', 'SI', 'PILOTO');
  `);

  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* no json */ }
    return { status: response.status, json, text, headers: response.headers };
  };
  const count = async () =>
    (await pool.request().query('SELECT COUNT(*) AS n FROM EMPLEADOS_GPS')).recordset[0].n;

  const hoy = '2026-12-07';
  let token = null;

  await check('health', async () => {
    const r = await call('GET', '/api/health');
    assert.equal(r.status, 200);
  });

  await check('verify empresa (sin cambios)', async () => {
    const r = await call('GET', '/api/empresas/verify/E1');
    assert.equal(r.status, 200);
    assert.equal(r.json.activo, true);
    assert.equal((await call('GET', '/api/empresas/verify/NOPE')).status, 404);
  });

  await check('verify empleado devuelve token (campo nuevo, compatible)', async () => {
    const r = await call('GET', '/api/empleados/verify/E1/EMP001');
    assert.equal(r.status, 200);
    assert.equal(r.json.activo, true);
    assert.equal(r.json.empleado, 'Juan Perez');
    assert.ok(r.json.token && r.json.token.length > 20);
    token = r.json.token;
    const r2 = await call('GET', '/api/empleados/verify/E1/EMP002');
    assert.equal(r2.json.activo, false);
    assert.equal(r2.json.token, undefined);
    assert.equal((await call('GET', '/api/empleados/verify/E1/XX')).status, 404);
  });

  await check('POST /api/gps formato app 1.0/1.1 (sin token)', async () => {
    const r = await call('POST', '/api/gps', { codigo: 'EMP001', fecha: hoy, hora: '08:00', latitud: 14.53, longitud: -91.67 });
    assert.equal(r.status, 200);
    assert.equal(r.json.message, 'Datos enviados');
    assert.equal(await count(), 1);
  });

  await check('POST /api/gps duplicado exacto -> 200 sin duplicar', async () => {
    const r = await call('POST', '/api/gps', { codigo: 'EMP001', fecha: hoy, hora: '08:00', latitud: 14.53, longitud: -91.67 });
    assert.equal(r.status, 200);
    assert.equal(await count(), 1);
  });

  await check('POST /api/gps invalido -> 400', async () => {
    assert.equal((await call('POST', '/api/gps', { codigo: 'EMP001', fecha: 'ayer', hora: '08:00', latitud: 1, longitud: 1 })).status, 400);
    assert.equal((await call('POST', '/api/gps', { codigo: 'EMP001', fecha: hoy, hora: '08:00', latitud: 200, longitud: 1 })).status, 400);
    assert.equal((await call('POST', '/api/gps', { codigo: 'EMP001' })).status, 400);
    const bad = await call('POST', '/api/gps', '{malformado');
    assert.equal(bad.status, 400);
    assert.equal(bad.json.message, 'JSON invalido');
  });

  await check('POST /api/gps con status F y lat 0 (compatibilidad)', async () => {
    const r = await call('POST', '/api/gps', { codigo: 'EMP001', fecha: hoy, hora: '08:01', latitud: 0, longitud: 0, status: 'F' });
    assert.equal(r.status, 200);
    assert.equal(await count(), 2);
  });

  await check('batch: inserta, dedupe en lote y contra BD, rechaza invalidos', async () => {
    const points = [
      { codigo: 'EMP001', fecha: hoy, hora: '08:00', latitud: 14.53, longitud: -91.67 }, // ya existe
      { codigo: 'EMP001', fecha: hoy, hora: '08:05', latitud: 14.54, longitud: -91.66 },
      { codigo: 'EMP001', fecha: hoy, hora: '08:05', latitud: 14.54, longitud: -91.66 }, // repetido en lote
      { codigo: 'EMP001', fecha: hoy, hora: '25:00', latitud: 14.5, longitud: -91.6 }, // invalido
      { codigo: 'EMP001', fecha: hoy, hora: '08:10', latitud: 14.55, longitud: -91.65 },
    ];
    const r = await call('POST', '/api/gps/batch', { points }, { 'X-Device-Token': token });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.inserted, 2);
    assert.equal(r.json.duplicates, 2);
    assert.deepEqual(r.json.rejected.map((x) => x.index), [3]);
    assert.equal(await count(), 4);
    const again = await call('POST', '/api/gps/batch', points.slice(0, 3));
    assert.equal(again.json.inserted, 0);
  });

  await check('batch grande (450, >200 por sentencia) conserva el orden', async () => {
    const points = Array.from({ length: 450 }, (_, i) => ({
      codigo: 'EMP001',
      fecha: '2026-12-06',
      hora: `${String(8 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
      latitud: 14.5 + i / 10000,
      longitud: -91.6,
    }));
    const r = await call('POST', '/api/gps/batch', { points });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.inserted, 450);
    const rows = (await pool.request().query("SELECT HORA FROM EMPLEADOS_GPS WHERE FECHA='2026-12-06' ORDER BY ID")).recordset;
    const horas = rows.map((x) => x.HORA);
    assert.deepEqual(horas, [...horas].sort());
  });

  await check('batch: limites (vacio 400, >max 413)', async () => {
    assert.equal((await call('POST', '/api/gps/batch', { points: [] })).status, 400);
    const many = Array.from({ length: 501 }, () => ({ codigo: 'X', fecha: hoy, hora: '01:00', latitud: 1, longitud: 1 }));
    assert.equal((await call('POST', '/api/gps/batch', many)).status, 413);
  });

  await check('REQUIRE_DEVICE_TOKEN=true: sin/mal token 401, con token 200', async () => {
    process.env.REQUIRE_DEVICE_TOKEN = 'true';
    try {
      const p = { codigo: 'EMP001', fecha: hoy, hora: '09:00', latitud: 14.6, longitud: -91.6 };
      assert.equal((await call('POST', '/api/gps', p)).status, 401);
      assert.equal((await call('POST', '/api/gps', p, { 'X-Device-Token': 'xxx' })).status, 401);
      assert.equal((await call('POST', '/api/gps/batch', [p], { 'X-Device-Token': 'xxx' })).status, 401);
      assert.equal((await call('POST', '/api/gps', p, { 'X-Device-Token': token })).status, 200);
      const p2 = { ...p, codigo: 'EMP003' };
      assert.equal((await call('POST', '/api/gps', p2, { 'X-Device-Token': token })).status, 401);
    } finally {
      process.env.REQUIRE_DEVICE_TOKEN = 'false';
    }
  });

  let jwt = null;
  await check('login panel', async () => {
    assert.equal((await call('POST', '/api/auth/login', { empnit: 'E1', clave: 'mala' })).status, 401);
    const r = await call('POST', '/api/auth/login', { empnit: 'E1', clave: 'clave1' });
    assert.equal(r.status, 200);
    jwt = r.json.token;
  });

  await check('GET /api/tracking: empleados (igual) + resumen (nuevo)', async () => {
    const r = await call('GET', `/api/tracking?fecha=${hoy}`, undefined, { Authorization: `Bearer ${jwt}` });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.empleados.length, 1);
    assert.equal(r.json.empleados[0].hora, '09:00');
    assert.ok(Array.isArray(r.json.resumen), 'resumen null');
    const juan = r.json.resumen.find((x) => x.codigo === 'EMP001');
    const sin = r.json.resumen.find((x) => x.codigo === 'EMP003');
    assert.equal(juan.puntos, 4);
    assert.equal(juan.hora, '09:00');
    assert.equal(juan.ultimaFecha, hoy);
    assert.equal(sin.puntos, 0);
    assert.equal(sin.hora, null);
    assert.equal(r.json.resumen.find((x) => x.codigo === 'EMP002').habilitado, false);
    assert.equal((await call('GET', `/api/tracking?fecha=${hoy}`)).status, 401);
  });

  await check('GET /api/tracking/:codigo ordenado por hora', async () => {
    const r = await call('GET', `/api/tracking/EMP001?fecha=${hoy}`, undefined, { Authorization: `Bearer ${jwt}` });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.conUbicacion.map((x) => x.hora), ['08:00', '08:05', '08:10', '09:00']);
    assert.equal(r.json.sinUbicacion.length, 1);
  });

  await check('export CSV', async () => {
    const r = await call('GET', `/api/tracking/export?fecha=${hoy}`, undefined, { Authorization: `Bearer ${jwt}` });
    assert.equal(r.status, 200, r.text);
    assert.match(r.headers.get('content-type'), /text\/csv/);
    const lines = r.text.replace(/^\uFEFF/, '').trim().split(/\r\n/);
    assert.equal(lines[0], 'CODIGO,EMPLEADO,FECHA,HORA,LATITUD,LONGITUD,STATUS,MAPA');
    assert.equal(lines.length, 1 + 5);
    const one = await call('GET', `/api/tracking/export?desde=2026-12-06&hasta=${hoy}&codigo=EMP001`, undefined, { Authorization: `Bearer ${jwt}` });
    assert.equal(one.text.trim().split(/\r\n/).length, 1 + 455);
    const tooLong = await call('GET', `/api/tracking/export?desde=2026-01-01&hasta=${hoy}`, undefined, { Authorization: `Bearer ${jwt}` });
    assert.equal(tooLong.status, 400);
    assert.equal((await call('GET', `/api/tracking/export?fecha=${hoy}`)).status, 401);
  });

  await check('/admin/registros protegido', async () => {
    delete process.env.ADMIN_USER;
    delete process.env.ADMIN_PASSWORD;
    assert.equal((await call('GET', '/admin/registros')).status, 404);
    process.env.ADMIN_USER = 'admin';
    process.env.ADMIN_PASSWORD = 'secreto';
    assert.equal((await call('GET', '/admin/registros')).status, 401);
    const auth = `Basic ${Buffer.from('admin:secreto').toString('base64')}`;
    const ok = await call('GET', '/admin/registros', undefined, { Authorization: auth });
    assert.equal(ok.status, 200);
    assert.match(ok.text, /EMP001/);
  });

  await check('panel estatico y SPA', async () => {
    assert.equal((await call('GET', '/mapa')).status, 200);
    assert.equal((await call('GET', '/js/views/mapa.js')).status, 200);
    assert.equal((await call('GET', '/api/no-existe')).status, 404);
  });

  await check('rate limit login (429)', async () => {
    let last = 0;
    for (let i = 0; i < 25; i += 1) {
      last = (await call('POST', '/api/auth/login', { empnit: 'E1', clave: 'mala' })).status;
    }
    assert.equal(last, 429);
  });

  server.close();
  await pool.close();
  for (const [status, name] of results) {
    console.log(status, name);
  }
  const failed = results.filter(([s]) => s === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} OK`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

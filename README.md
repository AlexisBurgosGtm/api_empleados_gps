# SALES TRACK – API y panel web

Node.js + Express 4 (CommonJS) + SQL Server (`mssql`). Panel SPA en `public/` (Bootstrap 5, Leaflet/OpenStreetMap, SweetAlert2, sin build). Login con EMPNIT/CLAVE de `EMPRESAS` → JWT (12 h).

## Arranque
- Local: `npm install && npm run dev` (lee `.env`, ver `.env.example`).
- Render (Web Service): Build `npm install`, Start `npm start` (`node src/index.js`). Render define `PORT`.

## Variables de entorno
Obligatorias: `JWT_SECRET`, `DB_SERVER`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (+ `DB_ENCRYPT`, `DB_TRUST_SERVER_CERTIFICATE`).
Nuevas/opcionales: ver `.env.example` (`REQUIRE_DEVICE_TOKEN`, `DEVICE_TOKEN_SECRET`, `ADMIN_USER`, `ADMIN_PASSWORD`, límites de tasa, `GPS_BATCH_MAX`, `TRUST_PROXY_HOPS`).

## Base de datos (SQL Server)
Tablas usadas: `EMPRESAS(EMPNIT, EMPRESA, CLAVE, TIPO, HABILITADO)`, `EMPLEADOS(EMPNIT, CODIGO, EMPLEADO, TIPO, TELEFONO, HABILITADO)`,
`EMPLEADOS_GPS(ID identity, CODIGO, FECHA, HORA 'HH:MM', LATITUD, LONGITUD, STATUS)` y la vista `data_tracking`.
Migraciones aditivas e idempotentes en `sql/` (001, 002 ya existentes; **003 nueva: índice**).

## Endpoints
| Método | Ruta | Auth | Notas |
|---|---|---|---|
| GET | /api/health | – | |
| GET | /api/empresas/verify/:empnit | – | app |
| GET | /api/empleados/verify/:empnit/:codigo | – | app; ahora incluye `token` si el empleado está habilitado |
| POST | /api/gps | token opcional | un punto `{codigo, fecha, hora, latitud, longitud, status?}` (sin cambios) |
| POST | /api/gps/batch | token opcional | **nuevo**: `{points:[...]}` (máx 500) → `{inserted, duplicates, rejected}` |
| POST | /api/auth/login | – | panel |
| GET | /api/tracking?fecha= | JWT | última posición por empleado + **`resumen`** (todos los empleados, puntos, última vez visto) |
| GET | /api/tracking/:codigo?fecha=&horaInicio=&horaFin= | JWT | recorrido (ahora ordenado por HORA) |
| GET | /api/tracking/export?fecha= o desde=&hasta=[&codigo=] | JWT | **nuevo**: CSV (máx 31 días) |
| CRUD | /api/empresas, /api/empleados | JWT ROOT | |
| GET | /admin/registros | HTTP Basic | antes pública; ahora requiere ADMIN_USER/ADMIN_PASSWORD |

Token de dispositivo: header `X-Device-Token` = HMAC-SHA256(secreto, `v1:` + CODIGO en mayúsculas), base64url.

## Pruebas locales
`test/smoke.js` corre contra un SQL Server **local** (se niega a correr si `DB_SERVER` no es 127.0.0.1/localhost):
```
node test/run-sql.js test/local-schema.sql   # DB_NAME=master
DB_NAME=gps_local node test/run-sql.js sql/003_empleados_gps_indice.sql
DB_SERVER=127.0.0.1 DB_USER=sa DB_PASSWORD=... DB_NAME=gps_local JWT_SECRET=x node test/smoke.js
```


## Mapa del panel (teselas)
OpenStreetMap bloquea las teselas que llegan **sin encabezado `Referer`** (responde HTTP 200 con una imagen "403 Access blocked").
La politica de OSM dice: *"Do not set a restrictive Referrer-Policy that prevents the Referer header being sent on requests to tile.openstreetmap.org"*.
Por eso el servidor envia `Referrer-Policy: strict-origin-when-cross-origin` (antes `same-origin`, que quitaba el Referer hacia otros dominios) y Leaflet crea las teselas con `referrerPolicy: 'strict-origin-when-cross-origin'`.

- El panel lee la configuracion del mapa desde `/config/map.js` (`window.SALES_TRACK_MAP`), generada con variables de entorno.
- Por defecto: OpenStreetMap `https://tile.openstreetmap.org/{z}/{x}/{y}.png` con atribucion "(c) OpenStreetMap contributors".
- Alternativa automatica: **Esri World Street Map** (no pide clave). Si OSM devuelve su imagen de bloqueo (se reconoce por su "huella" visual) o fallan varias teselas, el panel cambia solo a Esri.
- CARTO exige clave desde el 25-sep-2026 (sin clave muestra "API KEY REQUIRED"): `TILE_PROVIDER=carto` + `TILE_API_KEY=...`.
- Variables: ver `.env.example` (`TILE_PROVIDER`, `TILE_URL`, `TILE_ATTRIBUTION`, `TILE_API_KEY`, `TILE_FALLBACK_PROVIDER`, `TILE_FALLBACK_URL`, `CSP_ENABLED`).
- Se agrega `Content-Security-Policy` que permite los CDN usados (jsDelivr, unpkg) y los servidores de teselas configurados. `CSP_ENABLED=false` la desactiva.

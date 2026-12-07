// Ejecuta un archivo .sql (separado por GO) contra la BD configurada en el entorno. Solo pruebas locales.
const fs = require('fs');
const sql = require('mssql');

(async () => {
  const file = process.argv[2];
  const pool = await sql.connect({
    server: process.env.DB_SERVER,
    port: Number(process.env.DB_PORT) || 1433,
    database: process.env.DB_NAME || 'master',
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true },
  });
  const batches = fs.readFileSync(file, 'utf8').split(/^\s*GO\s*$/im).filter((b) => b.trim());
  for (const batch of batches) {
    await pool.request().batch(batch);
  }
  console.log(`OK ${file} (${batches.length} lotes)`);
  await pool.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

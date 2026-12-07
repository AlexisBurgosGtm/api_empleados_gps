-- Indice para busquedas por empleado/fecha (mapa, recorrido, exportacion)
-- y para la deduplicacion de puntos (CODIGO + FECHA + HORA + LATITUD + LONGITUD).
-- Aditivo e idempotente: se puede ejecutar varias veces. No modifica datos.
-- En tablas grandes puede tardar; ejecutar en horario de poco uso.
IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE object_id = OBJECT_ID(N'EMPLEADOS_GPS') AND name = 'IX_EMPLEADOS_GPS_CODIGO_FECHA_HORA'
)
BEGIN
  CREATE NONCLUSTERED INDEX IX_EMPLEADOS_GPS_CODIGO_FECHA_HORA
    ON EMPLEADOS_GPS (CODIGO, FECHA, HORA)
    INCLUDE (LATITUD, LONGITUD);
END;

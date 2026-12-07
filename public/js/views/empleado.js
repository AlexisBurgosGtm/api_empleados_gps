import { apiDownload, apiGet } from '../core/api.js';
import { alertError } from '../core/auth.js';
import { navigate } from '../core/router.js';
import { getSelectedFecha, setSelectedFecha } from '../core/state.js';
import { distanceKm, formatFechaDisplay, getTodayInputValue } from '../core/utils.js';
import { renderAppPage, renderPageHeader } from '../components/layout.js';
import {
  createRouteIcon,
  createEndpointIcon,
  bindRouteMarkerToggle,
  createRoutePolyline,
  createMap,
  destroyMap,
  fitMarkers,
} from '../components/mapHelpers.js';

// Saltos mayores a esto (km) entre dos puntos seguidos no se suman (ruido GPS).
const MAX_JUMP_KM = 5;

export const mount = async (root, params) => {
  const codigo = params.codigo;
  let fecha = getSelectedFecha();
  let horaInicio = '00:00';
  let horaFin = '23:59';
  const mapRef = { current: null };
  const layerRef = { current: null };

  root.innerHTML = renderAppPage({
    nav: 'mapa',
    header: renderPageHeader({
      badge: 'Empleado',
      title: '—',
      actions: `
        <a href="/mapa" class="btn btn-outline-light btn-sm" data-nav>
          <i class="fa-solid fa-arrow-left"></i> Volver
        </a>
        <span id="employee-codigo" class="header-meta"></span>
        <label class="date-filter-label" for="fecha-empleado-filtro">Fecha</label>
        <input type="date" id="fecha-empleado-filtro" class="form-control form-control-sm date-filter" value="${fecha}" />
        <label class="date-filter-label" for="hora-inicio-filtro">Desde</label>
        <input type="time" id="hora-inicio-filtro" class="form-control form-control-sm date-filter" value="${horaInicio}" />
        <label class="date-filter-label" for="hora-fin-filtro">Hasta</label>
        <input type="time" id="hora-fin-filtro" class="form-control form-control-sm date-filter" value="${horaFin}" />
        <button type="button" class="btn btn-outline-light btn-sm" id="employee-export-btn" title="Exportar recorrido a CSV">
          <i class="fa-solid fa-file-csv"></i> CSV
        </button>
      `,
    }),
    body: `
      <div class="map-stage">
        <div id="employee-map"></div>
        <div id="route-stats" class="route-stats hidden"></div>
        <div id="employee-map-loading" class="map-loading hidden">
          <div class="spinner-border text-light" role="status">
            <span class="visually-hidden">Cargando...</span>
          </div>
        </div>
      </div>
    `,
    className: 'view-empleado',
  });

  const $ = (selector) => root.querySelector(selector);

  const setLoading = (visible) => {
    $('#employee-map-loading')?.classList.toggle('hidden', !visible);
  };

  const renderStats = (registros, sinUbicacion) => {
    const box = $('#route-stats');
    if (!box) {
      return;
    }

    let km = 0;
    for (let i = 1; i < registros.length; i += 1) {
      const step = distanceKm(registros[i - 1], registros[i]);
      if (step < MAX_JUMP_KM) {
        km += step;
      }
    }

    const first = registros[0]?.hora ?? '--';
    const last = registros[registros.length - 1]?.hora ?? '--';
    box.innerHTML = `
      <div><span>Fecha</span><strong>${formatFechaDisplay(fecha)}</strong></div>
      <div><span>Puntos</span><strong>${registros.length}</strong></div>
      <div><span>Primer punto</span><strong>${first}</strong></div>
      <div><span>Ultimo punto</span><strong>${last}</strong></div>
      <div><span>Distancia aprox.</span><strong>${km.toFixed(1)} km</strong></div>
      ${sinUbicacion ? `<div><span>Sin ubicacion</span><strong>${sinUbicacion}</strong></div>` : ''}
    `;
    box.classList.remove('hidden');
  };

  const renderRoute = (registros) => {
    if (!mapRef.current || !layerRef.current) {
      return;
    }

    layerRef.current.clearLayers();
    const bounds = registros.map((item) => [item.latitud, item.longitud]);

    const routeLine = createRoutePolyline(bounds);
    if (routeLine) {
      layerRef.current.addLayer(routeLine);
    }

    registros.forEach((item, index) => {
      const latLng = [item.latitud, item.longitud];
      const isFirst = index === 0;
      const isLast = index === registros.length - 1;

      if ((isFirst || isLast) && registros.length > 1) {
        const marker = L.marker(latLng, {
          icon: createEndpointIcon(isFirst ? 'start' : 'end', item.hora),
          zIndexOffset: 1000,
        });
        layerRef.current.addLayer(marker);
        return;
      }

      const marker = L.marker(latLng, { icon: createRouteIcon(item.hora) });
      bindRouteMarkerToggle(marker, layerRef.current, mapRef.current);
      layerRef.current.addLayer(marker);
    });

    if (!bounds.length) {
      mapRef.current.setView([14.6349, -90.5069], 12);
      return;
    }

    fitMarkers(mapRef.current, bounds);
  };

  const loadDetail = async ({ leaveOnError = true } = {}) => {
    setLoading(true);

    try {
      const query = new URLSearchParams({ fecha, horaInicio, horaFin });
      const payload = await apiGet(`/api/tracking/${encodeURIComponent(codigo)}?${query.toString()}`);

      fecha = payload.fecha || fecha;
      horaInicio = payload.horaInicio || horaInicio;
      horaFin = payload.horaFin || horaFin;
      const title = root.querySelector('.page-title');
      if (title) {
        title.textContent = payload.empleado || '—';
      }
      $('#employee-codigo').textContent = payload.codigo ? `CODIGO: ${payload.codigo}` : '';
      $('#fecha-empleado-filtro').value = fecha;
      $('#hora-inicio-filtro').value = horaInicio;
      $('#hora-fin-filtro').value = horaFin;

      if (!mapRef.current) {
        mapRef.current = createMap('employee-map', layerRef);
      }

      const registros = payload.conUbicacion || [];
      renderRoute(registros);
      renderStats(registros, (payload.sinUbicacion || []).length);
    } catch (error) {
      if (error.message !== 'Sesión expirada') {
        await alertError('Error', error.message);
      }
      if (leaveOnError) {
        await navigate('/mapa');
      }
    } finally {
      setLoading(false);
    }
  };

  const onTimeFilterChange = () => {
    const nextInicio = $('#hora-inicio-filtro')?.value.trim() || '00:00';
    const nextFin = $('#hora-fin-filtro')?.value.trim() || '23:59';

    if (nextInicio > nextFin) {
      void alertError('Horario invalido', 'La hora inicio debe ser menor o igual a la hora fin.');
      $('#hora-inicio-filtro').value = horaInicio;
      $('#hora-fin-filtro').value = horaFin;
      return;
    }

    horaInicio = nextInicio;
    horaFin = nextFin;
    void loadDetail({ leaveOnError: false });
  };

  const onFechaChange = (event) => {
    fecha = event.target.value || getTodayInputValue();
    setSelectedFecha(fecha);
    void loadDetail({ leaveOnError: false });
  };

  const onExport = async () => {
    try {
      const query = new URLSearchParams({ fecha, codigo });
      await apiDownload(`/api/tracking/export?${query.toString()}`, `recorrido_${codigo}_${fecha}.csv`);
    } catch (error) {
      if (error.message !== 'Sesión expirada') {
        await alertError('Error', error.message);
      }
    }
  };

  const exportHandler = () => void onExport();
  $('#hora-inicio-filtro')?.addEventListener('change', onTimeFilterChange);
  $('#hora-fin-filtro')?.addEventListener('change', onTimeFilterChange);
  $('#fecha-empleado-filtro')?.addEventListener('change', onFechaChange);
  $('#employee-export-btn')?.addEventListener('click', exportHandler);

  await loadDetail();

  return () => {
    destroyMap(mapRef, layerRef);
  };
};

import { apiDownload, apiGet } from '../core/api.js';
import { getSession, logout, toast, alertError } from '../core/auth.js';
import { navigate } from '../core/router.js';
import { getSelectedFecha, setSelectedFecha } from '../core/state.js';
import { escapeHtml, getTodayInputValue, minutesSince, presenceFromMinutes } from '../core/utils.js';
import { renderAppPage, renderPageHeader, bindLogout, clientLogoutButton } from '../components/layout.js';
import { createEmployeeIcon, createMap, destroyMap, fitMarkers } from '../components/mapHelpers.js';

const AUTO_REFRESH_MS = 60 * 1000;

export const mount = async (root) => {
  const session = getSession();
  let fecha = getSelectedFecha();
  let filtro = '';
  let resumen = [];
  let empleadosMapa = [];
  let autoTimer = null;
  const mapRef = { current: null };
  const layerRef = { current: null };

  root.innerHTML = renderAppPage({
    nav: 'mapa',
    header: renderPageHeader({
      badge: 'Empresa',
      title: session.empresa || '—',
      actions: `
        <label class="date-filter-label" for="fecha-filtro">Fecha</label>
        <input type="date" id="fecha-filtro" class="form-control form-control-sm date-filter" value="${fecha}" />
        <span id="empleados-count" class="header-meta">0 empleados</span>
        <button type="button" class="btn btn-outline-light btn-sm" id="panel-toggle-btn" title="Lista de empleados">
          <i class="fa-solid fa-users"></i> Empleados
        </button>
        <button type="button" class="btn btn-outline-light btn-sm" id="export-btn" title="Exportar puntos del dia a CSV">
          <i class="fa-solid fa-file-csv"></i> CSV
        </button>
        <button type="button" class="btn btn-outline-light btn-sm" id="refresh-btn">
          <i class="fa-solid fa-rotate"></i> Refrescar
        </button>
        ${clientLogoutButton()}
      `,
    }),
    body: `
      <div class="map-stage">
        <div id="map"></div>
        <aside id="employee-panel" class="employee-panel">
          <div class="employee-panel-head">
            <input type="search" id="employee-search" class="form-control form-control-sm" placeholder="Buscar empleado o codigo" autocomplete="off" />
            <div class="employee-panel-legend">
              <span><i class="presence-dot presence-online"></i>En linea</span>
              <span><i class="presence-dot presence-recent"></i>&le; 1 h</span>
              <span><i class="presence-dot presence-offline"></i>Inactivo</span>
            </div>
          </div>
          <ul id="employee-list" class="employee-list"></ul>
          <div id="auto-refresh-note" class="employee-panel-foot"></div>
        </aside>
        <div id="map-loading" class="map-loading hidden">
          <div class="spinner-border text-light" role="status">
            <span class="visually-hidden">Cargando...</span>
          </div>
        </div>
      </div>
    `,
    className: 'view-mapa',
  });

  const $ = (selector) => root.querySelector(selector);
  const isToday = () => fecha === getTodayInputValue();

  const presenceFor = (item) => {
    // "En linea" solo tiene sentido si se ve el dia de hoy.
    if (!isToday()) {
      return item.hora ? { key: 'day', label: `Ultimo: ${item.hora}` } : { key: 'none', label: 'Sin datos este dia' };
    }
    const minutes = item.hora ? minutesSince(fecha, item.hora) : null;
    if (minutes === null && item.ultimaFecha) {
      return presenceFromMinutes(minutesSince(item.ultimaFecha, item.ultimaHora));
    }
    return presenceFromMinutes(minutes);
  };

  const renderList = () => {
    const list = $('#employee-list');
    if (!list) {
      return;
    }

    const source = resumen.length
      ? resumen
      : empleadosMapa.map((e) => ({ ...e, puntos: null, habilitado: true }));
    const term = filtro.trim().toLowerCase();
    const items = source.filter(
      (item) =>
        !term ||
        String(item.empleado).toLowerCase().includes(term) ||
        String(item.codigo).toLowerCase().includes(term),
    );

    if (!items.length) {
      list.innerHTML = '<li class="employee-list-empty">Sin empleados</li>';
      return;
    }

    list.innerHTML = items
      .map((item) => {
        const presence = presenceFor(item);
        const last =
          item.ultimaFecha && (!item.hora || !isToday())
            ? `Visto: ${escapeHtml(item.ultimaFecha)} ${escapeHtml(item.ultimaHora || '')}`
            : '';
        return `
          <li class="employee-item ${item.habilitado === false ? 'is-disabled' : ''}" data-codigo="${escapeHtml(item.codigo)}">
            <i class="presence-dot presence-${presence.key}"></i>
            <div class="employee-item-text">
              <strong>${escapeHtml(item.empleado || item.codigo)}</strong>
              <small>${escapeHtml(item.codigo)} · ${escapeHtml(presence.label)}${
                item.puntos !== null && item.puntos !== undefined ? ` · ${item.puntos} pts` : ''
              }${item.habilitado === false ? ' · deshabilitado' : ''}</small>
              ${last ? `<small class="employee-item-last">${last}</small>` : ''}
            </div>
            <button type="button" class="btn btn-sm btn-outline-light employee-route-btn" title="Ver recorrido">
              <i class="fa-solid fa-route"></i>
            </button>
          </li>
        `;
      })
      .join('');
  };

  const renderMarkers = () => {
    if (!mapRef.current || !layerRef.current) {
      return;
    }

    layerRef.current.clearLayers();
    const bounds = [];
    const term = filtro.trim().toLowerCase();

    empleadosMapa.forEach((item) => {
      if (!item.latitud || !item.longitud) {
        return;
      }
      if (
        term &&
        !String(item.empleado).toLowerCase().includes(term) &&
        !String(item.codigo).toLowerCase().includes(term)
      ) {
        return;
      }

      const latLng = [item.latitud, item.longitud];
      bounds.push(latLng);
      const presence = presenceFor(item);

      const marker = L.marker(latLng, {
        icon: createEmployeeIcon(item.empleado, item.fecha, item.hora, presence.key),
        interactive: true,
      });

      marker.on('click', () => {
        void navigate(`/empleado/${encodeURIComponent(item.codigo)}`);
      });

      layerRef.current.addLayer(marker);
    });

    const total = resumen.length || empleadosMapa.length;
    const conUbicacion = empleadosMapa.length;
    $('#empleados-count').textContent = resumen.length
      ? `${conUbicacion} de ${total} con ubicacion`
      : `${conUbicacion} empleado${conUbicacion === 1 ? '' : 's'}`;
    return bounds;
  };

  const setLoading = (visible) => {
    $('#map-loading')?.classList.toggle('hidden', !visible);
  };

  const loadTracking = async ({ silent = false, fit = true } = {}) => {
    setLoading(!silent);

    try {
      const payload = await apiGet(`/api/tracking?fecha=${encodeURIComponent(fecha)}`);
      const title = root.querySelector('.page-title');
      if (title) {
        title.textContent = payload.empresa || session.empresa || '—';
      }

      if (!mapRef.current && $('#map')) {
        mapRef.current = createMap('map', layerRef);
      } else {
        setTimeout(() => mapRef.current?.invalidateSize(), 150);
      }

      empleadosMapa = payload.empleados || [];
      resumen = Array.isArray(payload.resumen) ? payload.resumen : [];
      const bounds = renderMarkers();
      if (fit && bounds) {
        fitMarkers(mapRef.current, bounds);
      }
      renderList();

      const note = $('#auto-refresh-note');
      if (note) {
        const now = new Date();
        note.textContent = isToday()
          ? `Actualizacion automatica cada minuto · ${now.toLocaleTimeString('es-GT', { hour: '2-digit', minute: '2-digit' })}`
          : 'Fecha pasada: sin actualizacion automatica';
      }

      if (!silent) {
        await toast('Mapa actualizado');
      }
    } catch (error) {
      if (error.message !== 'Sesión expirada' && !silent) {
        await alertError('Error', error.message);
      } else if (error.message !== 'Sesión expirada') {
        console.error(error);
      }
    } finally {
      setLoading(false);
    }
  };

  const scheduleAutoRefresh = () => {
    if (autoTimer) {
      clearInterval(autoTimer);
    }
    autoTimer = setInterval(() => {
      if (isToday() && document.visibilityState === 'visible') {
        void loadTracking({ silent: true, fit: false });
      }
    }, AUTO_REFRESH_MS);
  };

  const onRefresh = () => void loadTracking();
  const onFechaChange = (event) => {
    fecha = event.target.value || getTodayInputValue();
    setSelectedFecha(fecha);
    void loadTracking({ silent: true });
  };
  const onSearch = (event) => {
    filtro = event.target.value || '';
    const bounds = renderMarkers();
    if (bounds?.length && filtro) {
      fitMarkers(mapRef.current, bounds);
    }
    renderList();
  };
  const onListClick = (event) => {
    const item = event.target.closest('.employee-item');
    if (!item) {
      return;
    }
    const codigo = item.dataset.codigo;
    if (event.target.closest('.employee-route-btn')) {
      void navigate(`/empleado/${encodeURIComponent(codigo)}`);
      return;
    }
    const found = empleadosMapa.find((e) => String(e.codigo) === codigo);
    if (found?.latitud && mapRef.current) {
      mapRef.current.setView([found.latitud, found.longitud], 16);
    } else {
      void navigate(`/empleado/${encodeURIComponent(codigo)}`);
    }
  };
  const onTogglePanel = () => {
    $('#employee-panel')?.classList.toggle('is-collapsed');
    setTimeout(() => mapRef.current?.invalidateSize(), 200);
  };
  const onExport = async () => {
    try {
      await apiDownload(`/api/tracking/export?fecha=${encodeURIComponent(fecha)}`, `recorridos_${fecha}.csv`);
    } catch (error) {
      if (error.message !== 'Sesión expirada') {
        await alertError('Error', error.message);
      }
    }
  };
  const onLogout = async () => {
    if (await logout()) {
      await navigate('/login', { replace: true });
    }
  };

  $('#refresh-btn')?.addEventListener('click', onRefresh);
  $('#fecha-filtro')?.addEventListener('change', onFechaChange);
  $('#employee-search')?.addEventListener('input', onSearch);
  $('#employee-list')?.addEventListener('click', onListClick);
  $('#panel-toggle-btn')?.addEventListener('click', onTogglePanel);
  $('#export-btn')?.addEventListener('click', () => void onExport());
  bindLogout(root, onLogout);

  if (window.matchMedia('(max-width: 768px)').matches) {
    $('#employee-panel')?.classList.add('is-collapsed');
  }

  await loadTracking({ silent: true });
  scheduleAutoRefresh();

  return () => {
    if (autoTimer) {
      clearInterval(autoTimer);
    }
    destroyMap(mapRef, layerRef);
  };
};

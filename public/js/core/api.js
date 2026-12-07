import { authHeaders, handleUnauthorized } from './auth.js';
import { parseJsonResponse } from './utils.js';
import { navigate } from './router.js';

export const apiFetch = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...authHeaders(),
      ...options.headers,
    },
  });

  const payload = await parseJsonResponse(response);

  if (response.status === 401) {
    await handleUnauthorized();
    await navigate('/login', { replace: true });
    throw new Error('Sesión expirada');
  }

  if (!response.ok) {
    const error = new Error(payload.message || 'Error en la solicitud');
    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload;
};

export const apiGet = (path) => apiFetch(path);

export const apiPost = (path, body) =>
  apiFetch(path, { method: 'POST', body: JSON.stringify(body) });

export const apiPut = (path, body) =>
  apiFetch(path, { method: 'PUT', body: JSON.stringify(body) });

export const apiPatch = (path) => apiFetch(path, { method: 'PATCH' });

export const apiDelete = (path) => apiFetch(path, { method: 'DELETE' });

/** Descarga un archivo de la API (con el token de sesion) y lo guarda con su nombre. */
export const apiDownload = async (path, fallbackName = 'descarga.csv') => {
  const response = await fetch(path, { headers: { ...authHeaders() } });

  if (response.status === 401) {
    await handleUnauthorized();
    await navigate('/login', { replace: true });
    throw new Error('Sesión expirada');
  }

  if (!response.ok) {
    const payload = await parseJsonResponse(response).catch(() => ({}));
    throw new Error(payload.message || 'No se pudo descargar');
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = match ? match[1] : fallbackName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

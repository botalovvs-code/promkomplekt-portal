// Тонкая обёртка над fetch: JSON, CSRF-заголовок, единый формат ошибок.

export class ApiError extends Error {
  constructor(message, status = 0, code = 'error', fields = {}, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields || {};
    this.data = data;
  }
}

let csrfToken = null;
let unauthorizedHandler = null;

export function setCsrfToken(token) {
  csrfToken = token || null;
}

export function getCsrfToken() {
  return csrfToken;
}

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const opts = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...headers },
  };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const upper = method.toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(upper) && csrfToken) {
    opts.headers['X-CSRF-Token'] = csrfToken;
  }

  let response;
  try {
    response = await fetch(path, opts);
  } catch (err) {
    throw new ApiError('Не удалось связаться с сервером. Проверьте подключение к сети.', 0, 'network_error');
  }

  const contentType = response.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    try { data = await response.json(); } catch { data = null; }
  } else {
    try { data = await response.text(); } catch { data = null; }
  }

  if (!response.ok) {
    const err = (data && typeof data === 'object' && data.error) ? data.error : {};
    if (response.status === 401 && unauthorizedHandler) unauthorizedHandler(err);
    throw new ApiError(err.message || 'Не удалось выполнить запрос. Попробуйте ещё раз.', response.status,
      err.code || 'error', err.fields || {}, data);
  }
  return data;
}

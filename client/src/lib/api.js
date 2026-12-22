export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || 'The server could not be reached. Check your connection and try again.');
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details;
  }
}

const cookie = (name) => document.cookie.split('; ').find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

async function request(method, url, body, retried = false) {
  const headers = {};
  if (method !== 'GET') {
    if (!cookie('ds_csrf')) await fetch('/api/v1/auth/csrf', { credentials: 'same-origin' });
    headers['x-csrf-token'] = decodeURIComponent(cookie('ds_csrf') || '');
  }
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api/v1${url}`, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
  } catch {
    throw new ApiError(0);
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    if (data?.error?.code === 'CSRF' && !retried) {
      await fetch('/api/v1/auth/csrf', { credentials: 'same-origin' });
      return request(method, url, body, true);
    }
    throw new ApiError(res.status, data);
  }
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  patch: (url, body) => request('PATCH', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  del: (url, body) => request('DELETE', url, body),
};

export const query = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== null && v !== undefined)).toString();
  return s ? `?${s}` : '';
};

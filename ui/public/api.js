// Thin fetch wrapper. The token comes from ?t= once, lives in memory (and
// sessionStorage so a reload keeps working) and is removed from the visible URL.
const STORAGE_KEY = 'toolbox.token';
let token = null;
let onUnauthorized = () => {};

export function initToken() {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('t');
  token = fromUrl;
  try {
    if (fromUrl) sessionStorage.setItem(STORAGE_KEY, fromUrl);
    else token = sessionStorage.getItem(STORAGE_KEY);
  } catch { /* storage may be blocked; the in-memory token is enough */ }
  if (fromUrl) {
    url.searchParams.delete('t');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
}

export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

/** kind: "network" | "timeout" | "auth" | "http" (HTTP error or {ok:false}) */
export class ApiError extends Error {
  constructor(kind, message, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

async function request(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const headers = { 'X-Toolbox-Token': token ?? '' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, {
      method, headers, cache: 'no-store', signal: controller.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'timeout' : 'network', String(e.message || e));
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) {
    onUnauthorized();
    throw new ApiError('auth', 'unauthorized', 401);
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error body */ }
  if (!res.ok || data?.ok === false) {
    throw new ApiError('http', data?.error || `HTTP ${res.status}`, res.status);
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body ?? {}),
};

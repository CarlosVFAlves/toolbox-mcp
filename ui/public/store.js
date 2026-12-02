// Shared state: the last /api/state, polling, optimistic switches and actions.
//
// `rev` goes up whenever something visible changed (new data, optimistic value,
// inline error, language). Views re-render only when their rev is stale.
import { api, setUnauthorizedHandler } from './api.js';
import { setServerNow } from './time.js';

const POLL_MS = 1500;
const ERROR_MS = 6000;

export const store = {
  state: null,      // last good /api/state
  error: null,      // ApiError of the last failed poll (null when healthy)
  lastOk: 0,        // local time of the last good poll
  unauthorized: false,
  rev: 0,
};

const listeners = new Set();
const overlay = new Map();  // key -> optimistic value, until the call and a fresh poll finish
const failures = new Map(); // key -> error message shown next to the control
const busy = new Set();     // keys of in-flight button actions
const latest = new Map();   // key -> id of the newest call (so an old finish does not clear a newer overlay)
let seq = 0;
let lastSignature = '';
let notifyQueued = false;

export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function bump() {
  store.rev++;
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => { notifyQueued = false; listeners.forEach((fn) => fn()); });
}

export const switchValue = (key, real) => (overlay.has(key) ? overlay.get(key) : real);
export const failureFor = (key) => failures.get(key) || null;
export const isBusy = (key) => busy.has(key);

// ---- polling ----------------------------------------------------------------

let inflight = null;

/** Fetch the state now. With fresh=true, wait for a poll already in flight (it may predate a change) and fetch again. */
export async function refresh(fresh = false) {
  if (inflight) {
    if (!fresh) return inflight;
    await inflight;
  }
  inflight = (async () => {
    try {
      const state = await api.get('/api/state');
      setServerNow(state.now);
      const { now, ...rest } = state; // `now` changes every poll; ignore it when deciding to re-render
      const signature = JSON.stringify(rest);
      const wasFailing = store.error !== null;
      store.state = state;
      store.error = null;
      store.lastOk = Date.now();
      if (signature !== lastSignature || wasFailing) { lastSignature = signature; bump(); }
    } catch (e) {
      if (e.kind === 'auth') return;
      store.error = e;
      bump();
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function startPolling() {
  const loop = async () => {
    if (store.unauthorized) return;
    await refresh();
    setTimeout(loop, POLL_MS);
  };
  loop();
}

setUnauthorizedHandler(() => { store.unauthorized = true; bump(); });

// ---- actions ----------------------------------------------------------------

function showFailure(key, message) {
  failures.set(key, message);
  setTimeout(() => { if (failures.get(key) === message) { failures.delete(key); bump(); } }, ERROR_MS);
}

/** Optimistic switch: show `value` at once, call the API, then reconcile with a fresh poll. */
async function toggle(key, value, call) {
  const id = ++seq;
  latest.set(key, id);
  overlay.set(key, value);
  failures.delete(key);
  bump();
  try {
    await call();
    await refresh(true);
  } catch (e) {
    if (e.kind === 'auth') return;
    showFailure(key, e.message);
  } finally {
    if (latest.get(key) === id) { overlay.delete(key); latest.delete(key); }
    bump();
  }
}

/** Button action: resolves {ok, error}; the key is "busy" meanwhile. */
async function run(key, call) {
  busy.add(key);
  bump();
  try {
    await call();
    await refresh(true);
    return { ok: true };
  } catch (e) {
    if (e.kind === 'auth') return { ok: false, error: e.message };
    showFailure(key, e.message);
    return { ok: false, error: e.message };
  } finally {
    busy.delete(key);
    bump();
  }
}

export const actions = {
  setSessionServer: (pid, name, enabled) =>
    toggle(`s:${pid}:${name}`, enabled, () => api.post('/api/session/server', { pid, name, enabled })),

  setAutostart: (name, autostart) =>
    toggle(`auto:${name}`, autostart, () => api.post('/api/server', { name, autostart })),

  setProfile: (client, name, visible) => {
    const current = store.state?.profiles?.[client]?.alwaysVisible ?? [];
    const alwaysVisible = visible ? [...new Set([...current, name])] : current.filter((n) => n !== name);
    return toggle(`prof:${client}:${name}`, visible, () => api.post('/api/profile', { client, alwaysVisible }));
  },

  setAdminEnabled: (enabled) => toggle('admin', enabled, () => api.post('/api/admin', { enabled })),
  setAgentMode: (mode) => toggle('agentMode', mode, () => api.post('/api/agent-config', { mode })),
  // `rev` pins the decision to the exact proposal the person saw: the server refuses if it changed in the meantime.
  decideProposal: (id, decision, rev) => run(`prop:${id}`, () => api.post('/api/proposal', { id, decision, rev })),

  updateServer: (name, fields) => run(`save:${name}`, () => api.post('/api/server', { name, ...fields })),
  refreshCache: (name) => run(`cache:${name}`, () => api.post('/api/cache/refresh', { name })),
  setLanguage: (language) => api.post('/api/language', { language }).catch(() => {}), // best effort: the choice is also kept locally
};

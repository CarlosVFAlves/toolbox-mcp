// Time helpers. Relative times are recomputed locally every second (tickTimes)
// against the server clock, so they never need a refetch.
import { t, locale } from './i18n.js';
import { h } from './dom.js';

let offset = 0; // serverNow - localNow, so a wrong local clock does not skew "12 s ago"

export const setServerNow = (serverNow) => { offset = serverNow - Date.now(); };
export const now = () => Date.now() + offset;

const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function relTime(ts) {
  const secs = Math.floor(Math.max(0, now() - ts) / 1000);
  if (secs < 5) return t('time.now');
  if (secs < 60) return t('time.sec', { n: secs });
  const mins = Math.floor(secs / 60);
  if (mins < 60) return t('time.min', { n: mins });
  const hours = Math.floor(mins / 60);
  const days = Math.round((dayStart(now()) - dayStart(ts)) / 86400000);
  if (days <= 0 || hours < 6) return t('time.hour', { n: hours });
  if (days === 1) return t('time.yesterday');
  if (days < 7) return t('time.days', { n: days });
  return new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

export const absTime = (ts) => new Date(ts).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'medium' });
export const clockTime = (ts) => new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** <time> showing a relative time with the exact timestamp as tooltip. */
export function timeEl(ts) {
  return h('time', { datetime: new Date(ts).toISOString(), title: absTime(ts), 'data-ts': ts, text: relTime(ts) });
}

/** Refresh every relative time under root; touches the DOM only when the text changed. */
export function tickTimes(root = document) {
  for (const el of root.querySelectorAll('time[data-ts]')) {
    const text = relTime(Number(el.getAttribute('data-ts')));
    if (el.textContent !== text) el.textContent = text;
  }
}

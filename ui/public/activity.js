// Activity: live timeline of usage events (newest first), grouped by day and hour.
import { h, patch } from './dom.js';
import { t, tn, locale } from './i18n.js';
import { store } from './store.js';
import { now, timeEl, clockTime } from './time.js';
import { clientBadge, status, emptyState, loadingState } from './ui.js';

const FILTERS = {
  all: () => true,
  calls: (e) => e.type === 'call',
  switches: (e) => e.type === 'enabled' || e.type === 'disabled',
  admin: (e) => e.type === 'admin',
};

export function createActivity() {
  const filter = { kind: 'all', server: '' }; // survives re-renders: lives outside the rebuilt list
  let rev = -1;
  let serverNames = null; // null until the first syncSelect, so an empty list still gets its "All servers" option

  const chips = h('div', { class: 'chips-bar', role: 'group', 'data-i18n-label': 'activity.filterKind' },
    Object.keys(FILTERS).map((kind) => {
      const chip = h('button', { type: 'button', class: 'chip-btn', 'aria-pressed': String(kind === 'all'), 'data-kind': kind, 'data-i18n': `activity.filter.${kind}` });
      chip.addEventListener('click', () => { filter.kind = kind; rev = -1; sync(); render(); });
      return chip;
    }));

  const select = h('select', { class: 'select', 'data-i18n-label': 'activity.filterServer' });
  select.addEventListener('change', () => { filter.server = select.value; rev = -1; render(); });
  const bar = h('div', { class: 'filters' }, chips, select);
  const list = h('div', { class: 'timeline' });
  const el = h('section', { id: 'view-activity', class: 'view' },
    h('div', { class: 'view-head' }, h('h2', { 'data-i18n': 'activity.title' }), h('p', { class: 'muted', 'data-i18n': 'activity.subtitle' })),
    bar, list);

  const sync = () => chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === filter.kind)));

  /** Keep the server <select> in step with the known servers without disturbing an open dropdown. */
  function syncSelect() {
    const names = [...new Set([...(store.state?.servers ?? []).map((s) => s.name), ...(store.state?.usage ?? []).map((e) => e.server).filter(Boolean)])].sort();
    const signature = names.join('\n');
    if (signature === serverNames || document.activeElement === select) return;
    serverNames = signature;
    select.replaceChildren(h('option', { value: '', 'data-i18n': 'activity.allServers', text: t('activity.allServers') }),
      ...names.map((n) => h('option', { value: n, text: n })));
    if (!names.includes(filter.server)) filter.server = '';
    select.value = filter.server;
  }

  function render() {
    syncSelect();
    patch(list, buildList);
  }

  function buildList() {
    const frag = document.createDocumentFragment();
    if (!store.state) { frag.append(loadingState(store.error !== null)); return frag; }
    const all = store.state.usage ?? [];
    const events = all.filter((e) => FILTERS[filter.kind](e) && (!filter.server || e.server === filter.server));
    if (!events.length) {
      const filtered = filter.kind !== 'all' || filter.server;
      const clear = filtered ? h('button', { type: 'button', class: 'btn btn-sm', onClick: () => { filter.kind = 'all'; filter.server = ''; select.value = ''; sync(); rev = -1; render(); } }, t('activity.clear')) : null;
      frag.append(emptyState(t(filtered ? 'activity.noMatchTitle' : 'activity.emptyTitle'), t(filtered ? 'activity.noMatchText' : 'activity.emptyText'), clear));
      return frag;
    }
    let currentGroup = null;
    let ul = null;
    for (const event of events) {
      const label = groupLabel(event.ts);
      if (label !== currentGroup) {
        currentGroup = label;
        frag.append(h('h3', { class: 'group-title', text: label }));
        ul = h('ul', { class: 'events card' });
        frag.append(ul);
      }
      ul.append(eventRow(event));
    }
    return frag;
  }

  return {
    el,
    update(force) {
      if (!force && rev === store.rev) return;
      rev = store.rev;
      render();
    },
  };
}

function groupLabel(ts) {
  const day = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const diff = Math.round((day(now()) - day(ts)) / 86400000);
  const date = new Date(ts);
  const dayText = diff <= 0 ? t('day.today') : diff === 1 ? t('day.yesterday')
    : date.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
  return `${dayText} · ${String(date.getHours()).padStart(2, '0')}:00`;
}

/** Sentence for an event. Names and free text are untrusted: only ever inserted as text. */
function eventText(e) {
  const target = e.server ? h('strong', { class: 'mono', text: e.tool ? `${e.server}.${e.tool}` : e.server }) : '';
  switch (e.type) {
    case 'call': return tn('event.call', { target });
    case 'enabled': return tn('event.enabled', { target });
    case 'disabled': return tn('event.disabled', { target });
    case 'connected': return [t('event.connected')];
    case 'disconnected': return [t('event.disconnected')];
    case 'admin': return [t('event.admin')];
    default: return [e.type];
  }
}

function eventRow(e) {
  const result = e.type === 'call' && e.ok != null ? status(e.ok ? 'on' : 'err', t(e.ok ? 'event.ok' : 'event.failed')) : null;
  return h('li', { class: 'event' },
    h('span', { class: 'event-time', title: new Date(e.ts).toLocaleString(locale()) }, h('span', { class: 'mono', text: clockTime(e.ts) }), timeEl(e.ts)),
    clientBadge(e.client),
    h('span', { class: 'event-text' },
      eventText(e),
      e.detail ? h('span', { class: 'event-detail muted', title: e.detail, text: ` ${e.detail}` }) : null),
    h('span', { class: 'event-result' }, e.ms != null ? h('span', { class: 'mono muted', text: `${e.ms} ms` }) : null, result));
}

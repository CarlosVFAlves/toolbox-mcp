// Shell: header (tabs + live summary), banner, routing, ticking clock, polling.
import { initToken } from './api.js';
import { h, icon } from './dom.js';
import { t, tn, setLang, getLang, storedLang, detectLang } from './i18n.js';
import { store, subscribe, bump, refresh, startPolling, actions } from './store.js';
import { timeEl, tickTimes } from './time.js';
import { status } from './ui.js';
import { createOverview } from './overview.js';
import { createApprovals } from './approvals.js';
import { createActivity } from './activity.js';
import { createAdmin } from './admin.js';
import { createSettings } from './settings.js';
import { updateServerDialog } from './server-dialog.js';

initToken();
setLang(detectLang(null));

const TABS = [
  { id: 'overview', icon: 'overview', view: createOverview() },
  { id: 'approvals', icon: 'shield', view: createApprovals(), badge: (s) => s?.proposals?.length ?? 0 },
  { id: 'activity', icon: 'activity', view: createActivity() },
  { id: 'admin', icon: 'lock', view: createAdmin(), badge: (s) => s?.admin?.pending?.length ?? 0 },
  { id: 'settings', icon: 'settings', view: createSettings({ onLanguage: changeLanguage }) },
];

const $ = (id) => document.getElementById(id);
const main = $('main');
let active = TABS.find((tab) => tab.id === location.hash.slice(1)) ?? TABS[0];

// ---- tabs -------------------------------------------------------------------

const tabButtons = new Map();
for (const tab of TABS) {
  const badge = h('span', { class: 'tab-badge', hidden: '' });
  const button = h('button', {
    type: 'button', role: 'tab', id: `tab-${tab.id}`, 'aria-controls': `view-${tab.id}`,
    class: 'tab', 'data-tab': tab.id,
  }, icon(tab.icon, 16), h('span', { 'data-i18n': `tab.${tab.id}` }), badge);
  button.addEventListener('click', () => select(tab, false));
  button.addEventListener('keydown', (e) => {
    const index = TABS.indexOf(tab);
    const target = { ArrowRight: TABS[(index + 1) % TABS.length], ArrowLeft: TABS[(index + TABS.length - 1) % TABS.length], Home: TABS[0], End: TABS[TABS.length - 1] }[e.key];
    if (!target) return;
    e.preventDefault();
    select(target, true);
  });
  tabButtons.set(tab.id, { button, badge });
  $('tabs').append(button);
  tab.view.el.setAttribute('role', 'tabpanel');
  tab.view.el.setAttribute('aria-labelledby', `tab-${tab.id}`);
  tab.view.el.hidden = true;
  main.append(tab.view.el);
}

function select(tab, focus) {
  active = tab;
  history.replaceState(null, '', `#${tab.id}`);
  for (const other of TABS) {
    const on = other === tab;
    const { button } = tabButtons.get(other.id);
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
    other.view.el.hidden = !on;
  }
  if (focus) tabButtons.get(tab.id).button.focus();
  tab.view.update(true);
}
window.addEventListener('hashchange', () => {
  const tab = TABS.find((x) => x.id === location.hash.slice(1));
  if (tab && tab !== active) select(tab, false);
});

// ---- language ---------------------------------------------------------------

function relabel() {
  document.documentElement.lang = getLang() === 'pt' ? 'pt-BR' : 'en';
  document.title = t('app.title');
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.getAttribute('data-i18n'));
  for (const el of document.querySelectorAll('[data-i18n-label]')) {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-label')));
  }
}

function changeLanguage(code) {
  setLang(code, true);
  actions.setLanguage(code);
  relabel();
  bump();
}

// ---- live summary pill --------------------------------------------------------

function updatePill() {
  const pill = $('pill');
  const state = store.state;
  if (!state) { pill.replaceChildren(status('off', t(store.error ? 'pill.offline' : 'pill.connecting'))); return; }
  const running = new Set(state.sessions.flatMap((s) => Object.entries(s.servers ?? {}).filter(([, on]) => on).map(([name]) => name))).size;
  const lastActivity = Math.max(0, ...state.sessions.map((s) => s.lastActivity ?? 0), state.usage?.[0]?.ts ?? 0);
  const awaiting = state.proposals?.length ?? 0;
  const parts = [
    status(store.error ? 'warn' : 'on', t('pill.conversations', { n: state.sessions.length })),
    t('pill.servers', { n: running }),
    awaiting ? h('a', { class: 'pill-alert', href: '#approvals' }, t('pill.awaiting', { n: awaiting })) : null,
    h('span', {}, lastActivity ? tn('pill.last', { time: timeEl(lastActivity) }) : t('pill.noActivity')),
  ].filter(Boolean);
  pill.replaceChildren(...parts.flatMap((part, i) => (i ? [h('span', { class: 'sep', 'aria-hidden': 'true', text: '·' }), part] : [part])));
}

function updateBadges() {
  for (const tab of TABS) {
    if (!tab.badge) continue;
    const n = tab.badge(store.state);
    const { badge } = tabButtons.get(tab.id);
    badge.hidden = n === 0;
    badge.textContent = String(n);
    badge.setAttribute('aria-label', t('tab.pendingCount', { n }));
  }
}

// ---- banner and expired screen --------------------------------------------------

function updateBanner() {
  const banner = $('banner');
  banner.hidden = !store.error;
  if (!store.error) return;
  const detail = store.error.kind === 'http' ? ` ${store.error.message}` : '';
  const text = t(store.state ? 'banner.stale' : 'banner.noData') + detail;
  const target = $('banner-text');
  if (target.textContent !== text) target.textContent = text; // same text again would be re-announced by screen readers
}
$('banner-retry').addEventListener('click', () => refresh());

// ---- rendering --------------------------------------------------------------------

let pointerDownAt = 0;
document.addEventListener('pointerdown', () => { pointerDownAt = Date.now(); }, true);
// Re-render just AFTER the click is delivered; replacing a node between mousedown and mouseup would swallow the click.
const release = () => { pointerDownAt = 0; setTimeout(render, 60); };
document.addEventListener('pointerup', release, true);
document.addEventListener('pointercancel', release, true);

function render() {
  if (store.unauthorized) { $('expired').hidden = false; return; }
  updatePill();
  updateBadges();
  updateBanner();
  updateServerDialog();
  const holdingPointer = pointerDownAt && Date.now() - pointerDownAt < 1500;
  if (!holdingPointer) active.view.update(false);
}

let languageFromServerApplied = false;
subscribe(() => {
  // First time the server tells us its language, honour it unless the user already chose one here.
  if (!languageFromServerApplied && store.state) {
    languageFromServerApplied = true;
    if (!storedLang() && store.state.language && store.state.language !== getLang()) {
      setLang(store.state.language, false);
      relabel();
    }
  }
  render();
});

setInterval(() => tickTimes(), 1000);

relabel();
select(active, false);
updatePill();
startPolling();

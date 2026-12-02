// Overview: servers (rows) x connected conversations (columns).
import { h, patch, folderName } from './dom.js';
import { t } from './i18n.js';
import { store, actions, switchValue } from './store.js';
import { timeEl } from './time.js';
import { switchEl, errorNote, clientBadge, kindBadge, status, callout, emptyState, loadingState } from './ui.js';
import { openServerDialog } from './server-dialog.js';

export function createOverview() {
  const el = h('section', { id: 'view-overview', class: 'view' });
  let rev = -1;
  return {
    el,
    update(force) {
      if (!force && rev === store.rev) return;
      rev = store.rev;
      patch(el, build);
    },
  };
}

function build() {
  const state = store.state;
  const frag = document.createDocumentFragment();
  frag.append(h('div', { class: 'view-head' },
    h('h2', { text: t('overview.title') }),
    h('p', { class: 'muted', text: t('overview.subtitle') })));
  if (!state) { frag.append(loadingState(store.error !== null)); return frag; }

  if (!state.sessions.length) frag.append(callout('info', t('overview.noSessions')));
  if (!state.servers.length) {
    frag.append(emptyState(t('overview.noServersTitle'), t('overview.noServersText')));
  } else {
    frag.append(matrix(state));
  }
  return frag;
}

function matrix(state) {
  const sessions = [...state.sessions].sort((a, b) => a.startedAt - b.startedAt);
  const hasSessions = sessions.length > 0;

  const head = h('tr', {},
    h('th', { scope: 'col', class: 'col-server' }, t('overview.colServer')),
    hasSessions
      ? sessions.map(sessionHead)
      : h('th', { scope: 'col', class: 'col-session' }, h('span', { class: 'muted', text: t('overview.colNoSession') })),
    h('th', { scope: 'col', class: 'col-defaults', title: t('overview.defaultsHint') }, t('overview.colDefaults')));

  const rows = state.servers.map((server) => h('tr', {},
    serverCell(state, server),
    hasSessions ? sessions.map((s) => sessionCell(s, server)) : placeholderCell(),
    defaultsCell(state, server)));

  return h('div', { class: 'card matrix-card' },
    h('div', { class: 'matrix-scroll', 'data-scroll': 'matrix', tabindex: '-1' },
      h('table', { class: 'matrix' },
        h('caption', { class: 'sr-only', text: t('overview.caption') }),
        h('thead', {}, head), h('tbody', {}, rows))));
}

function sessionHead(session) {
  const folder = folderName(session.cwd);
  const tip = [session.cwd, t('overview.pid', { pid: session.pid }) + (session.version ? ` · v${session.version}` : '')].join('\n');
  return h('th', { scope: 'col', class: 'col-session', title: tip },
    h('div', { class: 'ses' },
      clientBadge(session.client),
      h('div', { class: 'ses-folder', text: folder }),
      h('div', { class: 'ses-meta muted' }, t('overview.since'), ' ', timeEl(session.startedAt)),
      h('div', { class: 'ses-meta muted', text: t('overview.sessionCalls', { n: session.calls }) }),
      session.adminPending ? status('warn', t('overview.adminPending')) : null));
}

function serverCell(state, server) {
  const running = state.sessions.filter((s) => s.servers?.[server.name] === true).length;
  const tools = server.toolCount == null ? t('overview.toolsUnknown') : t('overview.tools', { n: server.toolCount });
  return h('th', { scope: 'row', class: 'col-server' },
    h('div', { class: 'srv' },
      h('div', { class: 'srv-top' },
        h('button', {
          type: 'button', class: 'srv-name', title: t('overview.openDetails', { server: server.name }),
          'data-key': `srv:${server.name}`, onClick: () => openServerDialog(server.name),
        }, server.name),
        kindBadge(server.kind)),
      h('div', { class: 'srv-desc', title: server.description || '', text: server.description || t('overview.noDescription') }),
      h('div', { class: 'srv-meta' },
        running ? status('on', t('overview.runningIn', { n: running })) : status('off', t('overview.notRunning')),
        h('span', { text: tools }),
        h('span', {}, t('overview.lastUsed'), ' ', server.lastUsed ? timeEl(server.lastUsed) : t('overview.never')),
        h('span', { text: t('overview.callsToday', { n: server.callsToday }) }))));
}

function sessionCell(session, server) {
  const key = `s:${session.pid}:${server.name}`;
  const label = t('overview.cellLabel', { server: server.name, client: session.client, folder: folderName(session.cwd) });
  return h('td', { class: 'cell' }, h('div', { class: 'cell-inner' },
    switchEl({
      key, label, checked: switchValue(key, session.servers?.[server.name] === true),
      onToggle: (on) => actions.setSessionServer(session.pid, server.name, on),
    }),
    errorNote(key)));
}

// With no conversation connected the switches stay visible but disabled.
const placeholderCell = () => h('td', { class: 'cell' }, h('div', { class: 'cell-inner' },
  switchEl({ key: 'placeholder', checked: false, disabled: true, label: t('overview.noSessionsShort'), title: t('overview.noSessionsShort'), onToggle() {} })));

function defaultsCell(state, server) {
  const name = server.name;
  const mini = (key, checked, caption, label, onToggle) => h('div', { class: 'mini' },
    switchEl({ key, checked: switchValue(key, checked), label, small: true, onToggle }),
    h('span', { class: 'mini-caption', 'aria-hidden': 'true', text: caption }),
    errorNote(key));
  const visible = (client) => (state.profiles?.[client]?.alwaysVisible ?? []).includes(name);
  const clientName = (client) => (client === 'codex' ? 'Codex' : 'Claude');

  return h('td', { class: 'col-defaults' }, h('div', { class: 'minis' },
    mini(`auto:${name}`, server.autostart, t('overview.autostart'), t('overview.autostartLabel', { server: name }), (on) => actions.setAutostart(name, on)),
    ['codex', 'claude'].map((client) =>
      mini(`prof:${client}:${name}`, visible(client), clientName(client),
        t('overview.profileLabel', { server: name, client: clientName(client) }), (on) => actions.setProfile(client, name, on)))));
}

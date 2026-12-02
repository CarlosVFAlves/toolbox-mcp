// Admin: "administrator access". Agents can ASK to run a command as administrator;
// a person approves each one in the elevated Windows dialog, never in this panel.
import { h, icon, patch } from './dom.js';
import { t } from './i18n.js';
import { store, actions, switchValue, isBusy } from './store.js';
import { timeEl } from './time.js';
import { switchEl, errorNote, clientBadge, status, callout, loadingState } from './ui.js';
import { copyText } from './approvals.js';

export function createAdmin() {
  const el = h('section', { id: 'view-admin', class: 'view' });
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
  const frag = document.createDocumentFragment();
  frag.append(h('div', { class: 'view-head' },
    h('h2', { text: t('admin.title') }),
    h('p', { class: 'muted', text: t('admin.subtitle') })));
  const admin = store.state?.admin;
  if (!admin) { frag.append(loadingState(store.error !== null)); return frag; }

  frag.append(callout('info', h('strong', { text: t('admin.honestTitle') }), ' ', t('admin.honestText')));
  frag.append(accessCard(admin), pendingCard(admin), recentCard(admin));
  return frag;
}

function accessCard(admin) {
  const enabled = switchValue('admin', admin.enabled);
  return h('section', { class: 'card pad' },
    h('div', { class: 'row-between' },
      h('div', {},
        h('h3', { text: t('admin.accessTitle') }),
        h('p', { class: 'muted', text: t('admin.accessText') })),
      h('div', { class: 'switch-line' },
        h('span', { class: 'switch-state', text: t(enabled ? 'admin.enabled' : 'admin.disabled') }),
        switchEl({ key: 'admin', checked: enabled, label: t('admin.enableLabel'), onToggle: (on) => actions.setAdminEnabled(on) }))),
    errorNote('admin'),
    h('dl', { class: 'facts' },
      h('dt', { text: t('admin.helper') }),
      h('dd', {}, admin.installed ? status('on', t('admin.installed')) : status('warn', t('admin.notInstalled')))),
    enabled && !admin.installed ? installSteps(admin.install) : null);
}

function pendingCard(admin) {
  const items = admin.pending ?? [];
  return h('section', { class: 'card pad' },
    h('h3', {}, t('admin.pendingTitle'), items.length ? h('span', { class: 'count', text: items.length }) : null),
    items.length
      ? h('ul', { class: 'plain' }, items.map((p) => h('li', { class: 'pending' },
        h('div', { class: 'pending-head' }, clientBadge(p.client), h('code', { class: 'hash', title: p.id, text: p.hash }), h('span', { class: 'muted' }, timeEl(p.createdAt))),
        h('div', { class: 'pending-summary mono', title: p.summary, text: p.summary }))))
      : h('p', { class: 'muted', text: t('admin.pendingEmpty') }),
    h('p', { class: 'note' }, icon('lock', 16), h('span', { text: t('admin.pendingNote') })));
}

const DECISION_TONE = { permitted: 'on', denied: 'err', expired: 'off', cancelled: 'off', error: 'warn' };

function recentCard(admin) {
  const items = admin.recent ?? [];
  return h('section', { class: 'card pad' },
    h('h3', { text: t('admin.recentTitle') }),
    items.length
      ? h('div', { class: 'table-scroll' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, ['admin.colWhen', 'admin.colClient', 'admin.colSummary', 'admin.colDecision', 'admin.colResult'].map((k) => h('th', { scope: 'col', text: t(k) })))),
        h('tbody', {}, items.map((r) => h('tr', {},
          h('td', {}, timeEl(r.when)),
          h('td', {}, clientBadge(r.client)),
          h('td', { class: 'cell-summary' }, h('span', { class: 'mono ellipsis', title: r.summary, text: r.summary }), h('code', { class: 'hash', text: r.hash })),
          h('td', {}, status(DECISION_TONE[r.decision] ?? 'off', t(`admin.decision.${r.decision}`))),
          h('td', { class: 'mono muted' }, r.exitCode != null ? t('admin.exitCode', { code: r.exitCode }) : '', r.aborted ? h('span', { title: r.aborted, text: r.aborted }) : null))))))
      : h('p', { class: 'muted', text: t('admin.recentEmpty') }));
}

/** No "install" button on purpose: the installer runs elevated, so a person runs it from their own PowerShell after checking its hash. */
function installSteps(info) {
  const cmd = info?.command || '';
  const code = h('code', { class: 'mono block', text: cmd });
  const copy = h('button', { type: 'button', class: 'btn btn-sm' }, icon('check', 14), h('span', { text: t('approvals.copy') }));
  copy.addEventListener('click', () => copyText(cmd, copy, code));
  return h('div', { class: 'install' },
    h('p', {}, h('strong', { text: t('admin.installTitle') })),
    h('p', { class: 'muted', text: t('admin.installText') }),
    h('ol', { class: 'steps' },
      h('li', { text: t('admin.installStep1') }),
      h('li', {}, h('span', { text: t('admin.installStep2') }), h('div', { class: 'cmdline' }, code, copy)),
      h('li', {}, h('span', { text: t('admin.installStep3') }),
        h('dl', { class: 'facts' },
          h('dt', { text: t('admin.installerHash') }), h('dd', { class: 'mono', text: info?.installerSha256 || '?' }),
          h('dt', { text: t('admin.helperHash') }), h('dd', { class: 'mono', text: info?.helperSha256 || '?' })))),
    callout('warn', h('strong', { text: t('admin.installWarnTitle') }), ' ', t('admin.installWarn')));
}

// Approvals: the security boundary. Agents may only PROPOSE servers or launch
// changes; nothing takes effect until a person approves it here, one by one.
import { h, icon, patch } from './dom.js';
import { t } from './i18n.js';
import { store, actions, bump, isBusy } from './store.js';
import { timeEl } from './time.js';
import { clientBadge, errorNote, callout, emptyState, loadingState } from './ui.js';

const ARM_MS = 2000; // Approve stays disabled this long after a card appears or changes
const armed = new Map(); // proposal id -> { fingerprint, since }
let armTimer = null;

export function createApprovals() {
  const el = h('section', { id: 'view-approvals', class: 'view' });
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

/** Is the Approve button of this proposal still locked? Also schedules the re-render that unlocks it. */
function isLocked(proposal) {
  const fingerprint = JSON.stringify([proposal.rev, proposal.action, proposal.name, proposal.current, proposal.proposed, proposal.warnings]);
  let entry = armed.get(proposal.id);
  if (!entry || entry.fingerprint !== fingerprint) {
    entry = { fingerprint, since: Date.now() };
    armed.set(proposal.id, entry);
  }
  const left = entry.since + ARM_MS - Date.now();
  if (left > 0) {
    clearTimeout(armTimer);
    armTimer = setTimeout(bump, left + 20);
  }
  return left > 0;
}

function build() {
  const frag = document.createDocumentFragment();
  frag.append(h('div', { class: 'view-head' },
    h('h2', { text: t('approvals.title') }),
    h('p', { class: 'muted', text: t('approvals.subtitle') })));
  const state = store.state;
  if (!state) { frag.append(loadingState(store.error !== null)); return frag; }

  const proposals = state.proposals ?? [];
  for (const id of armed.keys()) if (!proposals.some((p) => p.id === id)) armed.delete(id);

  frag.append(callout('warn', h('strong', { text: t('approvals.boundaryTitle') }), ' ', t('approvals.boundaryText')));
  if (!proposals.length) {
    frag.append(emptyState(t('approvals.emptyTitle'), t('approvals.emptyText')));
  } else {
    frag.append(h('div', { class: 'stack' }, proposals.map(card)));
  }
  return frag;
}

// ---- command lines ----------------------------------------------------------

const quote = (arg) => (arg === '' ? '""' : /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);

/** The exact text that would run: "command arg1 arg2" for stdio, the URL for http. */
function commandLine(spec) {
  if (spec.kind === 'http') return spec.url || '';
  return [spec.command, ...(spec.args || [])].filter((p) => p != null).map(quote).join(' ');
}

export async function copyText(text, button, source) {
  const label = button.querySelector('span');
  const original = label.textContent;
  let message;
  try {
    await navigator.clipboard.writeText(text);
    message = t('approvals.copied');
  } catch {
    // Clipboard blocked (e.g. plain http): select the text so Ctrl+C works.
    const range = document.createRange();
    range.selectNodeContents(source);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    message = t('approvals.copyManual');
  }
  label.textContent = message;
  setTimeout(() => { if (button.isConnected) label.textContent = original; }, 2000);
}

// ---- diff ---------------------------------------------------------------------

/** One comparable row per launch field: [labelKey, value-as-text|null, envKeys|null]. */
function fields(spec) {
  if (!spec) return null;
  const text = (v) => (v == null || v === '' ? null : String(v));
  return {
    kind: text(spec.kind),
    command: spec.kind === 'http' ? null : text(spec.command),
    args: spec.kind === 'http' ? [] : [...(spec.args || [])],
    url: spec.kind === 'http' ? text(spec.url) : null,
    cwd: text(spec.cwd),
    env: [...(spec.envKeys || [])],
  };
}

// Fields that are lists get one chip per item; items present on one side only are marked.
const LIST_FIELDS = ['args', 'env'];
const FIELD_ORDER = ['kind', 'command', 'args', 'url', 'cwd', 'env'];

/** List items that exist on one side only get a +/- mark (text, so it is not colour-only). */
function valueCell(field, value, other, mark) {
  if (LIST_FIELDS.includes(field)) {
    if (!value.length) return h('span', { class: 'muted', text: t('approvals.none') });
    return h('div', { class: 'chips' }, value.map((key) => {
      const changed = other && !other.includes(key);
      return h('code', { class: changed ? 'chip chip-changed' : 'chip' }, changed ? mark + ' ' : null, key);
    }));
  }
  return value == null ? h('span', { class: 'muted', text: t('approvals.none') }) : h('code', { class: 'mono-wrap', text: value });
}

function diffTable(current, proposed) {
  const before = fields(current);
  const after = fields(proposed);
  const rows = FIELD_ORDER.map((field) => {
    const a = before?.[field];
    const b = after[field];
    const list = LIST_FIELDS.includes(field);
    const empty = list ? !b.length && !(a?.length) : b == null && a == null;
    if (empty) return null;
    const same = JSON.stringify(a) === JSON.stringify(b);
    const changed = before && !same;
    return h('tr', { class: changed ? 'diff-changed' : '' },
      h('th', { scope: 'row' }, t(`approvals.field.${field}`)),
      before ? h('td', {}, valueCell(field, a, list ? b : undefined, '−')) : null,
      h('td', {}, valueCell(field, b, before && list ? a : undefined, '+'),
        before ? h('span', { class: changed ? 'diff-tag diff-tag-changed' : 'diff-tag', text: t(changed ? 'approvals.changed' : 'approvals.unchanged') }) : null));
  });
  return h('div', { class: 'diff-scroll' }, h('table', { class: 'diff' },
    h('thead', {}, h('tr', {},
      h('th', { scope: 'col' }, t('approvals.colField')),
      before ? h('th', { scope: 'col' }, t('approvals.colCurrent')) : null,
      h('th', { scope: 'col' }, t('approvals.colProposed')))),
    h('tbody', {}, rows)));
}

// ---- card ---------------------------------------------------------------------

function card(proposal) {
  const isUpdate = proposal.action === 'update';
  const line = commandLine(proposal.proposed);
  const cmdId = `cmd-${proposal.id}`;
  const cmd = h('pre', { class: 'cmd', tabindex: '0', 'data-scroll': cmdId, 'aria-label': t('approvals.fullCommand') }, line);
  const copy = h('button', { type: 'button', class: 'btn btn-sm' }, icon('check', 14), h('span', { text: t('approvals.copy') }));
  copy.addEventListener('click', () => copyText(line, copy, cmd));

  const busy = isBusy(`prop:${proposal.id}`);
  const locked = isLocked(proposal);
  const decide = (decision) => actions.decideProposal(proposal.id, decision, proposal.rev);

  return h('article', { class: 'card proposal', 'aria-label': t('approvals.cardLabel', { name: proposal.name }) },
    h('header', { class: 'proposal-head' },
      h('div', {},
        h('div', { class: 'proposal-title' },
          h('span', { class: `badge ${isUpdate ? 'badge-warn' : 'badge-accent'}`, text: t(isUpdate ? 'approvals.actionUpdate' : 'approvals.actionAdd') }),
          h('h3', { text: proposal.name })),
        h('p', { class: 'proposal-by muted' }, clientBadge(proposal.client), ' ', t('approvals.proposed'), ' ', timeEl(proposal.createdAt))),
    ),
    proposal.description ? h('p', { class: 'proposal-desc', text: proposal.description }) : null,
    isUpdate && proposal.currentDescription != null && proposal.currentDescription !== (proposal.description ?? '')
      ? h('p', { class: 'muted small' }, t('approvals.previousDescription'), ' ', h('span', { text: proposal.currentDescription || '(-)' }))
      : null,

    proposal.warnings?.length
      ? h('div', { class: 'warnings', role: 'group', 'aria-label': t('approvals.warnings') },
        h('strong', {}, icon('alert', 16), ' ', t('approvals.warnings')),
        h('ul', {}, proposal.warnings.map((w) => h('li', { text: w }))))
      : null,

    h('h4', { text: t(isUpdate ? 'approvals.whatChanges' : 'approvals.whatRuns') }),
    diffTable(proposal.current, proposal.proposed),

    h('h4', { class: 'cmd-head' }, t('approvals.fullCommand'), copy),
    cmd,
    proposal.proposed.cwd ? h('p', { class: 'muted small' }, t('approvals.runsIn'), ' ', h('code', { text: proposal.proposed.cwd })) : null,
    h('p', { class: 'muted small', text: t('approvals.envNote') }),

    h('p', { class: 'approve-note' }, icon('shield', 16), h('span', { text: t(proposal.proposed.kind === 'http' ? 'approvals.noteHttp' : 'approvals.noteStdio') })),
    h('footer', { class: 'proposal-actions' },
      // Reject comes first: it is what Tab reaches first, and the safe choice.
      h('button', { type: 'button', class: 'btn', 'data-key': `rej:${proposal.id}`, disabled: busy, onClick: () => decide('reject') }, icon('x', 16), t('approvals.reject')),
      h('button', {
        type: 'button', class: 'btn btn-primary', 'data-key': `app:${proposal.id}`, disabled: busy || locked,
        title: locked ? t('approvals.approveWaitHint') : null, onClick: () => decide('approve'),
      }, icon('check', 16), t(locked ? 'approvals.approveWait' : 'approvals.approve')),
      errorNote(`prop:${proposal.id}`)));
}

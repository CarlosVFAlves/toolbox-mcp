// Server details dialog. It lives outside the re-rendered views, so polling never
// closes it or wipes what is being typed; fields only follow outside changes
// while the user has not touched them.
import { h, icon } from './dom.js';
import { t } from './i18n.js';
import { store, actions, isBusy } from './store.js';
import { timeEl } from './time.js';
import { kindBadge } from './ui.js';

let dialog = null;
let current = null; // { name, baseline: {description, idleMinutes}, touched: {description, idleMinutes}, nodes }

export function openServerDialog(name) {
  dialog ??= document.getElementById('server-dialog');
  const server = store.state?.servers.find((s) => s.name === name);
  if (!server) return;

  const description = h('textarea', { id: 'sd-desc', class: 'input', rows: '3', maxlength: '500' });
  const idle = h('input', { id: 'sd-idle', class: 'input input-num', type: 'number', min: '0', max: '1440', step: '1', inputmode: 'numeric' });
  const stats = h('dl', { class: 'facts' });
  const notice = h('p', { class: 'note note-warn', role: 'status', hidden: '' }, icon('alert', 16), h('span'));
  const message = h('p', { class: 'muted small', role: 'status' });
  const save = h('button', { type: 'button', class: 'btn btn-primary' }, t('dialog.save'));
  const refresh = h('button', { type: 'button', class: 'btn' }, icon('refresh', 14), h('span'));
  const close = h('button', { type: 'button', class: 'btn', onClick: () => dialog.close() }, t('dialog.close'));

  current = { name, baseline: { description: server.description ?? '', idleMinutes: server.idleMinutes ?? 0 }, touched: {}, nodes: { description, idle, stats, notice, message, save, refresh } };
  description.addEventListener('input', () => { current.touched.description = description.value !== current.baseline.description; });
  idle.addEventListener('input', () => { current.touched.idleMinutes = Number(idle.value) !== current.baseline.idleMinutes; });
  save.addEventListener('click', () => saveChanges());
  refresh.addEventListener('click', async () => {
    const res = await actions.refreshCache(name);
    message.textContent = res.ok ? t('dialog.cacheDone') : res.error;
  });

  dialog.replaceChildren(h('form', { method: 'dialog', class: 'dialog-body', onSubmit: (e) => e.preventDefault() },
    h('header', { class: 'dialog-head' },
      h('h2', { id: 'sd-title', text: name }), kindBadge(server.kind)),
    h('label', { for: 'sd-desc', class: 'field-label', text: t('dialog.description') }), description,
    h('label', { for: 'sd-idle', class: 'field-label', text: t('dialog.idle') }), idle,
    h('p', { class: 'muted small', text: t('dialog.idleHint') }),
    notice,
    h('h3', { class: 'field-label', text: t('dialog.launch') }),
    h('pre', { class: 'cmd', tabindex: '0', title: t('dialog.launchHint'), text: server.target || '' }),
    stats,
    h('footer', { class: 'dialog-actions' }, refresh, h('span', { class: 'spacer' }), close, save),
    message));

  description.value = current.baseline.description;
  idle.value = String(current.baseline.idleMinutes);
  renderLive();
  dialog.addEventListener('close', () => {
    current = null;
    // The row was re-rendered while the dialog was open, so the browser cannot restore focus by itself.
    document.querySelector(`[data-key="srv:${CSS.escape(name)}"]`)?.focus();
  }, { once: true });
  dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); }; // click on the backdrop
  dialog.showModal();
  description.focus();
}

/** Called on every store change: refresh the live parts, keep the user's edits. */
export function updateServerDialog() {
  if (current && dialog?.open) renderLive();
}

async function saveChanges() {
  const { name, nodes, touched, baseline } = current;
  const fields = {};
  if (touched.description) fields.description = nodes.description.value;
  if (touched.idleMinutes) fields.idleMinutes = Math.max(0, Math.floor(Number(nodes.idle.value) || 0));
  if (!Object.keys(fields).length) { nodes.message.textContent = t('dialog.nothingToSave'); return; }
  const result = await actions.updateServer(name, fields);
  if (!current) return;
  nodes.message.textContent = result.ok ? t('dialog.saved') : result.error;
  if (result.ok) {
    if ('description' in fields) { baseline.description = fields.description; touched.description = false; }
    if ('idleMinutes' in fields) { baseline.idleMinutes = fields.idleMinutes; touched.idleMinutes = false; }
  }
}

function renderLive() {
  const { name, baseline, touched, nodes } = current;
  const server = store.state?.servers.find((s) => s.name === name);
  const gone = !server;
  nodes.save.disabled = gone || isBusy(`save:${name}`);
  nodes.refresh.disabled = gone || isBusy(`cache:${name}`);
  nodes.refresh.querySelector('span').textContent = t(isBusy(`cache:${name}`) ? 'settings.refreshing' : 'settings.refresh');
  if (gone) { showNotice(t('dialog.removed')); return; }

  // Follow outside changes only for untouched fields; warn when a touched one changed underneath.
  const outside = { description: server.description ?? '', idleMinutes: server.idleMinutes ?? 0 };
  let conflict = false;
  for (const [field, node] of [['description', nodes.description], ['idleMinutes', nodes.idle]]) {
    if (outside[field] === baseline[field]) continue;
    if (touched[field]) { conflict = true; continue; }
    baseline[field] = outside[field];
    node.value = String(outside[field]);
  }
  showNotice(conflict ? t('dialog.changedElsewhere') : '');

  nodes.stats.replaceChildren(
    h('dt', { text: t('dialog.tools') }), h('dd', { text: server.toolCount == null ? t('overview.toolsUnknown') : String(server.toolCount) }),
    h('dt', { text: t('overview.lastUsed') }), h('dd', {}, server.lastUsed ? timeEl(server.lastUsed) : t('overview.never')),
    h('dt', { text: t('dialog.calls') }), h('dd', { text: t('dialog.callsValue', { today: server.callsToday, total: server.totalCalls }) }));
}

function showNotice(text) {
  const { notice } = current.nodes;
  notice.hidden = !text;
  notice.querySelector('span').textContent = text;
}

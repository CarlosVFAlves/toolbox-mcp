// Reusable visual pieces shared by the views.
import { h, icon } from './dom.js';
import { t } from './i18n.js';
import { failureFor } from './store.js';

/**
 * Accessible toggle: a real <button role="switch">, so Space and Enter work.
 * `key` lets patch() put the keyboard focus back after a re-render.
 */
export function switchEl({ key, checked, label, disabled = false, title, small = false, onToggle }) {
  const button = h('button', {
    type: 'button',
    class: small ? 'switch switch-sm' : 'switch',
    role: 'switch',
    'aria-checked': String(checked),
    'aria-label': label,
    title: title || label,
    'data-key': key,
    disabled,
  }, h('span', { class: 'track' }, h('span', { class: 'thumb' }, icon('check', 12))));
  button.addEventListener('click', () => onToggle(!checked));
  return button;
}

/** Short inline error that follows a switch whose call failed. */
export function errorNote(key) {
  const message = failureFor(key);
  if (!message) return null;
  return h('div', { class: 'inline-error', role: 'alert', title: message }, icon('alert', 12), h('span', { text: message }));
}

export function clientKind(client) {
  if (/claude/i.test(client)) return 'claude';
  if (/codex/i.test(client)) return 'codex';
  return 'other';
}

export const clientBadge = (client) =>
  h('span', { class: `client client-${clientKind(client)}` }, icon(clientKind(client), 13), h('span', { text: client }));

export const kindBadge = (kind) => h('span', { class: 'badge', title: t(`kind.${kind}.hint`) }, kind);

/** Status = shape + text, never colour alone. tone: on | off | warn | err */
export const status = (tone, text) => h('span', { class: `status status-${tone}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), text);

export function callout(tone, ...children) {
  return h('div', { class: `callout callout-${tone}` }, icon(tone === 'warn' ? 'alert' : 'info', 18), h('div', {}, ...children));
}

export function emptyState(title, text, ...extra) {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-icon' }, icon('empty', 28)),
    h('h3', { text: title }), h('p', { class: 'muted', text }), ...extra);
}

/** Shown by views before the first successful poll. */
export const loadingState = (failed) => emptyState(t(failed ? 'loading.failedTitle' : 'loading.title'), t(failed ? 'loading.failedText' : 'loading.text'));

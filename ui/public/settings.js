// Settings: language, what agents may change, tool cache, about.
import { h, icon, patch } from './dom.js';
import { t, LANGS, getLang } from './i18n.js';
import { store, actions, switchValue, isBusy } from './store.js';
import { errorNote, loadingState } from './ui.js';

const AGENT_MODES = ['off', 'propose', 'free'];

export function createSettings({ onLanguage }) {
  const el = h('section', { id: 'view-settings', class: 'view' });
  let rev = -1;
  const build = () => buildView(onLanguage);
  return {
    el,
    update(force) {
      if (!force && rev === store.rev) return;
      rev = store.rev;
      patch(el, build);
    },
  };
}

/** Native radios: arrow keys, focus and grouping come for free. */
function radioGroup({ name, legend, options, value, onChange }) {
  return h('fieldset', { class: 'radios' },
    h('legend', { class: 'sr-only', text: legend }),
    options.map((o) => h('label', { class: `radio${o.tone ? ` radio-${o.tone}` : ''}` },
      h('input', { type: 'radio', name, value: o.value, 'data-key': `${name}:${o.value}`, checked: o.value === value, onChange: () => onChange(o.value) }),
      h('span', { class: 'radio-body' }, h('span', { class: 'radio-title', text: o.title }), o.text ? h('span', { class: 'radio-text muted', text: o.text }) : null))));
}

function buildView(onLanguage) {
  const state = store.state;
  const frag = document.createDocumentFragment();
  frag.append(h('div', { class: 'view-head' }, h('h2', { text: t('settings.title') })));

  frag.append(h('section', { class: 'card pad' },
    h('h3', { text: t('settings.language') }),
    h('p', { class: 'muted', text: t('settings.languageText') }),
    radioGroup({
      name: 'lang', legend: t('settings.language'), value: getLang(),
      options: LANGS.map((l) => ({ value: l.code, title: l.label })),
      onChange: onLanguage,
    })));

  if (!state) { frag.append(loadingState(store.error !== null)); return frag; }

  const mode = switchValue('agentMode', state.agentConfig?.mode ?? 'propose');
  frag.append(h('section', { class: 'card pad' },
    h('h3', { text: t('settings.agentTitle') }),
    h('p', { class: 'muted', text: t('settings.agentText') }),
    radioGroup({
      name: 'agentMode', legend: t('settings.agentTitle'), value: mode,
      options: AGENT_MODES.map((m) => ({ value: m, title: t(`settings.mode.${m}`), text: t(`settings.mode.${m}.text`), tone: m === 'free' ? 'warn' : null })),
      onChange: (m) => actions.setAgentMode(m),
    }),
    mode === 'free' ? h('p', { class: 'note note-warn' }, icon('alert', 16), h('span', { text: t('settings.freeWarning') })) : null,
    errorNote('agentMode')));

  frag.append(h('section', { class: 'card pad' },
    h('h3', { text: t('settings.cacheTitle') }),
    h('p', { class: 'muted', text: t('settings.cacheText') }),
    state.servers.length
      ? h('ul', { class: 'plain cache-list' }, state.servers.map((s) => cacheRow(s)))
      : h('p', { class: 'muted', text: t('settings.cacheEmpty') })));

  frag.append(h('section', { class: 'card pad' },
    h('h3', { text: t('settings.about') }),
    h('dl', { class: 'facts' },
      h('dt', { text: t('settings.version') }), h('dd', { class: 'mono', text: state.version }),
      h('dt', { text: t('settings.privacy') }), h('dd', { text: t('settings.privacyText') }))));
  return frag;
}

function cacheRow(server) {
  const key = `cache:${server.name}`;
  const busy = isBusy(key);
  return h('li', { class: 'cache-row' },
    h('div', { class: 'cache-info' },
      h('strong', { class: 'ellipsis', title: server.name, text: server.name }),
      h('span', { class: 'muted', text: server.toolCount == null ? t('overview.toolsUnknown') : t('overview.tools', { n: server.toolCount }) })),
    h('button', {
      type: 'button', class: 'btn btn-sm', 'data-key': key, disabled: busy,
      'aria-label': t('settings.refreshLabel', { server: server.name }), onClick: () => actions.refreshCache(server.name),
    }, icon('refresh', 14), t(busy ? 'settings.refreshing' : 'settings.refresh')),
    errorNote(key));
}

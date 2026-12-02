// Tiny DOM helpers. Everything is built with DOM APIs (never innerHTML) because
// names, descriptions and summaries coming from the API are untrusted text.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('div', {class: 'x', onClick: fn}, 'text', childNode, [more]) */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === false && !key.startsWith('aria-')) continue;
    else el.setAttribute(key, value === true && !key.startsWith('aria-') ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

// 24x24 stroke icons (paths only, drawn with currentColor).
const ICONS = {
  overview: ['M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v4H4zM14 15h6v4h-6z'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  admin: ['M12 3 4.5 6v5.5c0 4.5 3.1 8 7.5 9.5 4.4-1.5 7.5-5 7.5-9.5V6z', 'M9 12l2 2 4-4'],
  settings: ['M4 7h10M18 7h2M4 17h2M10 17h10', 'M16 5v4M8 15v4'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  x: ['M6 6l12 12M18 6 6 18'],
  minus: ['M6 12h12'],
  alert: ['M12 9v4M12 17h.01', 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z'],
  info: ['M12 11v5M12 8h.01', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
  clock: ['M12 7v5l3 2', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
  refresh: ['M20 11a8 8 0 0 0-14.5-3.5L4 9', 'M4 4v5h5', 'M4 13a8 8 0 0 0 14.5 3.5L20 15', 'M20 20v-5h-5'],
  lock: ['M5 11h14v9H5z', 'M8 11V8a4 4 0 0 1 8 0v3'],
  claude: ['M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4'],
  codex: ['M9 7l-5 5 5 5M15 7l5 5-5 5'],
  other: ['M4 6h16v12H4z', 'M8 10l3 2-3 2M13 14h3'],
  server: ['M4 5h16v6H4zM4 13h16v6H4z', 'M8 8h.01M8 16h.01'],
  shield: ['M12 3 4.5 6v5.5c0 4.5 3.1 8 7.5 9.5 4.4-1.5 7.5-5 7.5-9.5V6z'],
  empty: ['M3 8l3-4h12l3 4v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M3 8h5l1 3h6l1-3h5'],
};

export function icon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  for (const d of ICONS[name] || ICONS.info) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/**
 * Replace `container`'s content with build() while keeping what the user would
 * notice losing: keyboard focus (found again through data-key), scroll positions
 * of [data-scroll] regions and of the window.
 */
export function patch(container, build) {
  const active = document.activeElement;
  const focusKey = container.contains(active) ? active.getAttribute('data-key') : null;
  const scrolls = [...container.querySelectorAll('[data-scroll]')]
    .map((el) => [el.getAttribute('data-scroll'), el.scrollLeft, el.scrollTop]);
  const pageY = window.scrollY;

  container.replaceChildren(build());

  for (const [id, left, top] of scrolls) {
    const el = container.querySelector(`[data-scroll="${CSS.escape(id)}"]`);
    if (el) { el.scrollLeft = left; el.scrollTop = top; }
  }
  if (window.scrollY !== pageY) window.scrollTo(0, pageY);
  if (focusKey) container.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

/** Last path segment: "C:\\a\\b\\project" -> "project". */
export function folderName(path) {
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(path || '');
}

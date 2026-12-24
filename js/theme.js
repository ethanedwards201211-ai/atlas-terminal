/* ==========================================================================
   Themes. The colours and fonts of each theme live in css/terminal.css as
   variables; this file switches between them and hands those colours to the
   parts that draw on a canvas (the charts and the small row lines), which
   can't read CSS by themselves.

   To add a theme: add its id here, and a :root[data-theme='your-id'] block
   of variables in css/terminal.css.
   ========================================================================== */
import { store } from './util.js';

export const THEMES = [
  { id: 'mission', name: 'Mission' },      // black and white, launch-control style
  { id: 'atlas', name: 'Atlas' },          // black, neon blue and red
];

let cache = null;
export const theme = () => document.documentElement.dataset.theme || THEMES[0].id;

export function setTheme(id, bus) {
  if (!THEMES.some((t) => t.id === id)) return false;
  document.documentElement.dataset.theme = id;
  store.set('theme', id);
  cache = null;
  bus.emit('theme', id);
  return true;
}
export const nextTheme = () => THEMES[(THEMES.findIndex((t) => t.id === theme()) + 1) % THEMES.length].id;

/** The current theme's colours and fonts, read once from the stylesheet. */
export function pal() {
  if (cache) return cache;
  const cs = getComputedStyle(document.documentElement), v = (name) => cs.getPropertyValue(name).trim();
  cache = { up: v('--up'), down: v('--down'), ink: v('--ink'), dim: v('--dim'), accent: v('--accent'), panel: v('--panel'), maFast: v('--ma-fast'), maSlow: v('--ma-slow'), grid: v('--chart-grid'), mono: v('--mono') };
  return cache;
}

/** '#19e68c', 0.3 -> 'rgba(25,230,140,0.3)'. Canvas drawing needs real colours, not CSS variables. */
export function fade(hex, a) {
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return hex;
  const n = parseInt(h, 16);
  return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}

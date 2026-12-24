/* ==========================================================================
   The Grid workspace: two, four or six tiles side by side.

   Every tile is yours to set. By default a tile is a chart: click it, then
   pick a market (from the Markets panel or the command line) and a
   timeframe. The small menu in a tile's header swaps the chart for another
   widget: headlines, movers, currencies or sessions. The bar across the top
   sets how many tiles there are and offers ready-made arrangements
   (GRID_PRESETS in js/config.js).

   What is in each tile is remembered in this browser.
   ========================================================================== */
import { DEFAULTS, GRID_PRESETS } from '../config.js';
import { h, store } from '../util.js';
import { ChartPanel } from './chart.js';
import { News, Movers, FxTable, Sessions } from './side.js';

const MAX = 6, COUNTS = [2, 4, 6];
/** What a tile can hold. make(el) builds the widget inside el the first time it is shown. */
const KINDS = [
  { id: 'chart', label: 'Chart' },
  { id: 'news', label: 'Headlines', make: (el, g) => { el.classList.add('news-panel'); new News(el, g.market); } },
  { id: 'movers', label: 'Movers', title: 'Movers', make: (el, g) => new Movers(el, g.market, (id) => g.opts.pick(id)) },
  { id: 'fx', label: 'Currencies', title: 'Currencies', make: (el, g) => new FxTable(el, g.market, g.bus) },
  { id: 'sessions', label: 'Sessions', make: (el) => { el.classList.add('sessions'); new Sessions(el); } },
];
const kind = (id) => KINDS.find((k) => k.id === id) || KINDS[0];

export class Grid {
  /** opts: { pick(id) -> chart a market in the active tile, onSelect() -> called when the active tile changes } */
  constructor(root, market, bus, opts) {
    Object.assign(this, { root, market, bus, opts, tiles: [] });
    const saved = store.get('grid.layout', null);
    this.count = saved && COUNTS.includes(saved.count) ? saved.count : 4;
    this.kinds = saved && Array.isArray(saved.kinds) ? saved.kinds.slice(0, MAX) : [];
    this.at = Math.min(this.count - 1, Math.max(0, store.get('cell', 0) | 0));
    const first = !saved;                                            // nothing saved yet: start from the default arrangement
    const preset = GRID_PRESETS.find((p) => p.id === DEFAULTS.grid) || GRID_PRESETS[0];
    if (first) { this.count = COUNTS.includes(preset.tiles.length) ? preset.tiles.length : 4; preset.tiles.forEach((t, i) => store.set('chart.grid' + i, { id: t.id, tf: t.tf, src: 'native' })); }
    this.build();
    for (let i = 0; i < this.count; i++) this.tile(i);
    this.paint();
    if (first) this.save();
  }

  build() {
    const e = this.el = {
      counts: h('div', { class: 'seg', role: 'group', 'aria-label': 'Number of tiles' }, COUNTS.map((n) => h('button', { type: 'button', 'data-n': n, title: n + ' tiles', onclick: () => this.setCount(n) }, String(n)))),
      preset: h('select', { 'aria-label': 'Ready-made arrangements', title: 'Ready-made arrangements. Edit the list in js/config.js.', onchange: (ev) => { const p = GRID_PRESETS.find((x) => x.id === ev.target.value); ev.target.value = ''; if (p) this.arrange(p.tiles); } },
        h('option', { value: '' }, 'Presets\u2026'), GRID_PRESETS.map((p) => h('option', { value: p.id }, p.name))),
    };
    this.bar = h('div', { class: 'grid-bar' }, h('span', { class: 'gb-t' }, 'Tiles'), e.counts, e.preset, h('span', { class: 'gb-hint' }, 'Click a tile, then pick a market. Each tile\u2019s menu swaps its chart for another widget.'));
    this.root.replaceChildren(this.bar);
  }

  /** Build tile i if it does not exist yet. A tile keeps its chart alive behind any widget shown in its place. */
  tile(i) {
    if (this.tiles[i]) return this.tiles[i];
    const t = { i, kind: kind(this.kinds[i]).id, chart: null, made: {} };
    t.chartEl = h('section', { class: 'panel', 'aria-label': 'Chart ' + (i + 1) });
    t.widgetEl = h('section', { class: 'panel tile-widget', 'aria-label': 'Widget ' + (i + 1), hidden: true });
    t.pick = h('select', { class: 'tile-pick', 'aria-label': 'What tile ' + (i + 1) + ' shows', title: 'What this tile shows', onchange: (ev) => this.setKind(i, ev.target.value) }, KINDS.map((k) => h('option', { value: k.id }, k.label)));
    t.el = h('div', { class: 'tile' }, t.chartEl, t.widgetEl);
    t.el.addEventListener('pointerdown', () => this.select(i));
    t.el.addEventListener('focusin', () => this.select(i));
    this.tiles[i] = t;
    this.root.append(t.el);
    const preset = (GRID_PRESETS.find((p) => p.id === DEFAULTS.grid) || GRID_PRESETS[0]).tiles;
    const start = preset[i % preset.length];
    t.chart = new ChartPanel(t.chartEl, this.market, this.bus, { key: 'grid' + i, compact: true, id: start.id, tf: start.tf });
    this.show(t);
    return t;
  }
  /** Put the right thing on screen for a tile, and move its menu into whichever header is showing. */
  show(t) {
    const k = kind(t.kind), isChart = k.id === 'chart';
    t.chartEl.hidden = !isChart; t.widgetEl.hidden = isChart;
    t.pick.value = k.id;
    if (isChart) { t.chartEl.querySelector('.c-ctl').before(t.pick); return; }   // end of the name row, so it never pushes the timeframe buttons onto a second line
    if (!t.made[k.id]) {                                             // each widget is built once per tile and kept
      const box = h('div', { class: 'tile-body', 'data-kind': k.id });
      const inner = h('div', { class: 'tile-inner' });
      box.append(k.title ? h('header', { class: 'p-head' }, h('h2', {}, k.title)) : '', inner);
      k.make(k.title ? inner : box, this);                           // widgets with their own header fill the whole box
      if (!k.title) inner.remove();
      t.made[k.id] = box;
    }
    t.widgetEl.replaceChildren(t.made[k.id]);
    const head = t.made[k.id].querySelector('.p-head');
    if (head) head.append(t.pick);
  }

  /* ---- changing things --------------------------------------------------------------- */
  setKind(i, id) { const t = this.tile(i); t.kind = kind(id).id; this.kinds[i] = t.kind; this.show(t); this.save(); this.select(i, true); }
  setCount(n) {
    if (!COUNTS.includes(n)) return;
    this.count = n;
    for (let i = 0; i < n; i++) this.tile(i);
    if (this.at >= n) this.at = 0;
    this.paint(); this.save(); this.opts.onSelect();
  }
  /** Set tiles to charts: list of { id, tf }. Makes room for them all (2, 4 or 6 tiles). */
  arrange(list) {
    const want = list.slice(0, MAX), n = COUNTS.find((c) => c >= want.length) || MAX;
    this.setCount(n);
    want.forEach((w, i) => {
      const t = this.tile(i), m = this.market.get(w.id), can = m ? this.market.can(m) : null;
      t.kind = 'chart'; this.kinds[i] = 'chart'; this.show(t);
      if (can) t.chart.src = can.candles && (!w.tf || can.tfs.includes(w.tf)) ? 'native' : 'tv';       // the terminal's own candles when it has them on that timeframe
      t.chart.show(w.id, w.tf || undefined);
    });
    this.save(); this.select(0, true);
  }
  select(i, force) {
    if (i >= this.count || (!force && i === this.at)) return;
    this.at = i; store.set('cell', i);
    this.paint(); this.opts.onSelect();
  }
  save() { store.set('grid.layout', { count: this.count, kinds: this.tiles.map((t) => t.kind) }); }
  paint() {
    this.root.dataset.n = this.count;
    for (const b of this.el.counts.children) { const on = +b.dataset.n === this.count; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    this.tiles.forEach((t, i) => { t.el.hidden = i >= this.count; const on = i === this.at; t.chartEl.classList.toggle('active', on); t.widgetEl.classList.toggle('active', on); });
  }

  /* ---- for the rest of the terminal ---------------------------------------------------- */
  /** The chart panels of the tiles on screen that are showing a chart, in order. */
  charts() { return this.tiles.slice(0, this.count).filter((t) => t.kind === 'chart').map((t) => t.chart); }
  /** The chart to act on: the active tile's, or failing that the first tile showing a chart. */
  activeChart() { const t = this.tiles[this.at]; return t && this.at < this.count && t.kind === 'chart' ? t.chart : this.charts()[0] || null; }
}

/* ==========================================================================
   The Markets panel (every market in groups, one row each) and the ticker
   tape across the top. Both only repaint rows whose numbers changed, at most
   once per screen frame, however fast the prices arrive.
   ========================================================================== */
import { BOARD, DEFAULTS, TAGS } from '../config.js';
import { h, fmt, dir, sparkline, store, perFrame } from '../util.js';
import { pal } from '../theme.js';

const line = (d) => { const p = pal(); return d === 'up' ? p.up : d === 'down' ? p.down : p.dim; };

export class Board {
  constructor(root, market, bus, onPick) {
    Object.assign(this, { root, market, bus, onPick });
    this.rows = new Map(); this.dirty = new Set(); this.closed = new Set(store.get('board.closed', []));
    this.flush = perFrame(() => this.paint());
    this.build();
    bus.on('quote', (id) => { if (this.rows.has(id)) { this.dirty.add(id); this.flush(); } });
    bus.on('catalogue', () => this.build());
    bus.on('pins', () => this.build());
    bus.on('theme', () => { for (const [id, r] of this.rows) { r.line = null; this.dirty.add(id); } this.flush(); });
    bus.on('focus', (id) => this.mark(id));
    window.addEventListener('resize', () => { for (const id of this.rows.keys()) { this.rows.get(id).line = null; this.dirty.add(id); } this.flush(); });
  }

  build() {
    const body = h('div', { class: 'board-body' });
    this.rows.clear();
    const pins = store.get('pins', []);                         // pinned markets move to a group of their own at the top
    for (const group of [{ title: 'Pinned', ids: pins }, ...BOARD]) {
      const markets = group.ids.filter((id) => group.title === 'Pinned' || !pins.includes(id)).map((id) => this.market.get(id)).filter((m) => m && !m.missing);
      if (!markets.length) continue;
      const open = !this.closed.has(group.title);
      const list = h('div', { class: 'rows', hidden: !open });
      const head = h('button', { type: 'button', class: 'group', 'aria-expanded': String(open), onclick: () => {
        const now = list.hidden; list.hidden = !now; head.setAttribute('aria-expanded', String(now));
        if (now) this.closed.delete(group.title); else this.closed.add(group.title);
        store.set('board.closed', [...this.closed]);
        if (now) for (const m of markets) { this.rows.get(m.id).line = null; this.dirty.add(m.id); } this.flush();
      } }, h('span', {}, group.title), h('span', { class: 'count num' }, String(markets.length)));
      for (const m of markets) list.append(this.row(m));
      body.append(head, list);
    }
    this.root.replaceChildren(body);
    for (const id of this.rows.keys()) this.dirty.add(id);
    this.mark(this.active); this.flush();
  }

  row(m) {
    const r = { m, px: h('span', { class: 'px num' }), pct: h('span', { class: 'pct num' }), tag: h('span', { class: 'tag' }), canvas: h('canvas', { class: 'spark', 'aria-hidden': 'true' }), shown: null, line: null };
    r.el = h('button', { type: 'button', class: 'row', 'data-id': m.id, title: m.name, onclick: () => this.onPick(m.id) },
      h('span', { class: 'sym' }, h('b', {}, m.ticker), h('span', { class: 'nm' }, m.name)), r.canvas, r.px, r.pct, r.tag);
    if (!this.watching) this.watching = new Set();
    if (!this.watching.has(m.id)) { this.watching.add(m.id); this.market.watch(m.id); this.market.wantSpark(m.id); }
    this.rows.set(m.id, r);
    return r.el;
  }

  mark(id) {
    this.active = id;
    for (const [rid, r] of this.rows) r.el.classList.toggle('on', rid === id);
  }

  paint() {
    for (const id of this.dirty) {
      const r = this.rows.get(id); if (!r) continue;
      const m = r.m, q = this.market.quote(id), tag = this.market.tag(m, q);
      const text = q && q.last != null ? fmt.price(q.last, m.dp) : m.feed === 'tv' ? 'chart' : '\u2014';
      if (r.px.textContent !== text) {
        if (r.shown != null && q && q.last != null && q.last !== r.shown) {       // brief flash in the direction of the tick
          r.px.classList.remove('tick-up', 'tick-down'); void r.px.offsetWidth; r.px.classList.add(q.last > r.shown ? 'tick-up' : 'tick-down');
        }
        r.px.textContent = text; r.shown = q ? q.last : null;
      }
      const d = q ? dir(q.pct) : 'flat';
      r.pct.textContent = q && q.pct != null ? fmt.pct(q.pct) : '';
      r.pct.className = 'pct num ' + d;
      if (r.tag.textContent !== tag) { r.tag.textContent = tag; r.tag.dataset.t = tag; r.tag.title = TAGS[tag] || ''; }
      r.el.classList.toggle('old', !!(q && q.stale));
      if (q && q.spark && (r.line !== q.spark || r.lineDir !== d) && r.canvas.clientWidth) { sparkline(r.canvas, q.spark, line(d)); r.line = q.spark; r.lineDir = d; }
    }
    this.dirty.clear();
  }
}

/** The strip of prices that scrolls under the top bar. Hover or focus pauses it. */
export class Tape {
  constructor(root, market, bus, onPick) {
    Object.assign(this, { root, market, bus, onPick });
    this.cells = new Map(); this.dirty = new Set();
    this.flush = perFrame(() => this.paint());
    this.build();
    bus.on('quote', (id) => { if (this.cells.has(id)) { this.dirty.add(id); this.flush(); } });
    bus.on('catalogue', () => this.build());
  }
  build() {
    const ids = DEFAULTS.tape.filter((id) => { const m = this.market.get(id); return m && !m.missing; });
    this.cells.clear();
    const run = (hidden) => h('div', { class: 'tape-run', 'aria-hidden': hidden ? 'true' : null }, ids.map((id) => {
      const m = this.market.get(id), c = { px: h('span', { class: 'num' }), pct: h('span', { class: 'num pct' }) };
      if (!this.cells.has(id)) this.cells.set(id, []);
      this.cells.get(id).push(c);
      return h('button', { type: 'button', class: 'tape-item', tabindex: hidden ? '-1' : null, onclick: () => this.onPick(id) }, h('b', {}, m.ticker), c.px, c.pct);
    }));
    const before = this.built || [];
    this.built = ids;
    for (const id of ids) this.market.watch(id);                // take the new set before letting go of the old, so shared markets never drop out
    for (const id of before) this.market.unwatch(id);
    this.root.replaceChildren(h('div', { class: 'tape-track', style: '--n:' + ids.length }, run(false), run(true)));   // two copies, so the loop has no seam
    for (const id of ids) this.dirty.add(id);
    this.flush();
  }
  paint() {
    for (const id of this.dirty) {
      const m = this.market.get(id), q = this.market.quote(id);
      for (const c of this.cells.get(id) || []) {
        c.px.textContent = q && q.last != null ? fmt.price(q.last, m.dp) : '\u2014';
        c.pct.textContent = q && q.pct != null ? fmt.pct(q.pct) : '';
        c.pct.className = 'num pct ' + (q ? dir(q.pct) : 'flat');
      }
    }
    this.dirty.clear();
  }
}

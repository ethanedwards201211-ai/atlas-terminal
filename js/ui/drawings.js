/* ==========================================================================
   Drawings: levels, trend lines, zones and notes on the native chart.

   A drawing belongs to a market, not to a timeframe: it is stored with real
   prices and times, so a line drawn on the 15-minute chart is still in the
   right place on the hourly one. They are kept in this browser and survive
   a reload. TradingView's chart is a separate product inside a frame, so
   drawings only show on the terminal's own (Native) chart.

   Shapes, as saved:
     { kind: 'level', price, text }                       a horizontal line
     { kind: 'line',  t1, p1, t2, p2, text, extend }      a line between two points, carried on to the right when extend is true
     { kind: 'zone',  p1, p2, text }                      a shaded band between two prices
     { kind: 'note',  t, p, text }                        words pinned to a point
     { kind: 'arrow', t, p, dir, text }                   an arrow at one candle: dir 'down' points at it from above, 'up' from below
     { kind: 'box',   t1, t2, p1, p2, text }              a rectangle around a stretch of time and price
     { kind: 'vline', t, text }                           a vertical line at a moment in time
     { kind: 'path',  pts: [{ t, p, text }], text, closed } a pattern: an outline through several points, each with an optional label
   Every shape also has n (its number), pen (a colour name) and by ('you' or 'assistant').
   ========================================================================== */
import { store, fmt } from '../util.js';
import { pal, fade } from '../theme.js';

const LC = window.LightweightCharts;
export const PENS = { yellow: '#ffd60a', white: '#ffffff', blue: '#4cc3ff', green: '#5fd38a', red: '#ff6b6b', purple: '#c792ff' };
const KEEP = 40;                         // drawings kept per market; the oldest drop off
const ink = (s) => PENS[s.pen] || PENS.yellow;

/** The saved drawings of each market, and the one place they are changed. */
export const Shapes = {
  list(id) { return store.get('draw.' + id, []); },
  write(id, list, bus) { store.set('draw.' + id, list.slice(-KEEP)); bus.emit('draw', id); },
  add(id, shape, bus) {
    const list = Shapes.list(id), s = { ...shape, n: list.reduce((m, x) => Math.max(m, x.n || 0), 0) + 1 };
    Shapes.write(id, [...list, s], bus);
    return s;
  },
  remove(id, n, bus) { const list = Shapes.list(id), next = list.filter((s) => s.n !== n); Shapes.write(id, next, bus); return list.length - next.length; },
  clear(id, bus) { const had = Shapes.list(id).length; Shapes.write(id, [], bus); return had; },
  /** One line of plain words for a shape, for lists and receipts. price: number -> string. */
  words(s, price) {
    const t = s.text ? ' \u201c' + s.text + '\u201d' : '';
    if (s.kind === 'level') return 'Level ' + price(s.price) + t;
    if (s.kind === 'zone') return 'Zone ' + price(Math.min(s.p1, s.p2)) + ' to ' + price(Math.max(s.p1, s.p2)) + t;
    if (s.kind === 'line') return 'Line ' + price(s.p1) + ' to ' + price(s.p2) + t;
    if (s.kind === 'box') return 'Box ' + price(Math.min(s.p1, s.p2)) + ' to ' + price(Math.max(s.p1, s.p2)) + t;
    if (s.kind === 'arrow') return 'Arrow' + t + ' at ' + price(s.p);
    if (s.kind === 'vline') return 'Vertical line' + t;
    if (s.kind === 'path') return 'Pattern' + t + ' through ' + s.pts.length + ' points';
    return 'Note' + t + ' at ' + price(s.p);
  },
};

/** Draws one chart panel's shapes. Levels are the chart's own price lines; everything else is painted on its canvas. */
export class DrawLayer {
  constructor(panel) {
    this.panel = panel; this.lines = []; this.shapes = [];
    const view = { zOrder: () => 'top', renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace((scope) => this.paint(scope.context, scope.mediaSize)) }) };
    this.primitive = {
      attached: (p) => { this.request = p.requestUpdate; },
      detached: () => { this.request = null; },
      updateAllViews: () => {},
      paneViews: () => [view],
      autoscaleInfo: (from, to) => this.stretch(from, to),
    };
    panel.candles.attachPrimitive(this.primitive);
    panel.bus.on('draw', (id) => { if (id === panel.id) this.sync(); });
    // Option-click (Alt-click) on the chart drops a level at that price
    panel.chart.subscribeClick((e) => {
      if (!e.point || !e.sourceEvent || !e.sourceEvent.altKey || panel.source() !== 'native' || e.paneIndex) return;       // a click in the RSI panel is not a price
      const price = panel.candles.coordinateToPrice(e.point.y);
      if (price != null && isFinite(price)) Shapes.add(panel.id, { kind: 'level', price: +(+price).toFixed(panel.dp == null ? 2 : panel.dp), text: '', by: 'you' }, panel.bus);
    });
  }

  /** Re-read this market's shapes and redraw. Called when the market, the candles or the shapes change. */
  sync() {
    const p = this.panel;
    for (const l of this.lines) p.candles.removePriceLine(l);
    this.lines = [];
    this.shapes = p.source() === 'native' && p.bars.length ? Shapes.list(p.id) : [];
    // on a narrow chart (a phone, a Grid tile) a level's label keeps only its first words, so the labels do not cover the candles: "resistance (turned 3\u00d7)" becomes "resistance"
    const narrow = p.compact || (p.el.lw.clientWidth && p.el.lw.clientWidth < 520), title = (t) => (narrow ? String(t).split(/\s*[,(]/)[0].slice(0, 14) : t);
    for (const s of this.shapes) if (s.kind === 'level') this.lines.push(p.candles.createPriceLine({ price: s.price, color: ink(s), lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: title(s.text || ''), axisLabelColor: ink(s), axisLabelTextColor: '#000' }));
    if (this.request) this.request();
  }

  /** Where a moment in time sits across the chart, in pixels. Works between candles and past the last one. */
  x(time) {
    const bars = this.panel.bars, n = bars.length;
    if (!n) return null;
    const sec = this.panel.tfObj().sec;
    let at;
    if (time <= bars[0].time) at = (time - bars[0].time) / sec;
    else if (time >= bars[n - 1].time) at = n - 1 + (time - bars[n - 1].time) / sec;
    else {
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (bars[mid].time <= time) lo = mid; else hi = mid; }
      at = lo + (time - bars[lo].time) / (bars[hi].time - bars[lo].time);
    }
    return this.panel.chart.timeScale().logicalToCoordinate(at);
  }
  y(price) { return this.panel.candles.priceToCoordinate(price); }

  /**
   * Let the price scale make room for drawings that sit just outside the candles,
   * so a level drawn a little above the chart is visible straight away. Drawings
   * far away are left out (they would squash the candles flat) and get an arrow
   * at the edge instead.
   */
  stretch(from, to) {
    const bars = this.panel.bars;
    if (!this.shapes.length || !bars.length) return null;
    let hi = -Infinity, lo = Infinity;
    for (let i = Math.max(0, Math.floor(from)); i <= Math.min(bars.length - 1, Math.ceil(to)); i++) { hi = Math.max(hi, bars[i].high); lo = Math.min(lo, bars[i].low); }
    if (!(hi > lo)) return null;
    const reach = hi - lo; let top = hi, bottom = lo;
    for (const s of this.shapes) for (const v of s.kind === 'level' ? [s.price] : s.kind === 'zone' || s.kind === 'box' ? [s.p1, s.p2] : s.kind === 'note' || s.kind === 'arrow' ? [s.p] : s.kind === 'path' ? s.pts.map((q) => q.p) : []) {
      if (v > hi && v <= hi + reach) top = Math.max(top, v);
      if (v < lo && v >= lo - reach) bottom = Math.min(bottom, v);
    }
    return top === hi && bottom === lo ? null : { priceRange: { minValue: bottom, maxValue: top } };
  }

  /* ---- painting ---------------------------------------------------------------- */
  paint(g, size) {
    if (!this.shapes.length) return;
    const W = size.width, H = size.height, font = '500 11px ' + pal().mono;
    this.stacked = { up: 0, down: 0 };                               // arrows for off-screen levels sit one under another
    g.save(); g.font = font; g.textBaseline = 'middle'; g.lineJoin = 'round';
    for (const s of this.shapes) {
      const c = ink(s);
      if (s.kind === 'zone') this.zone(g, s, c, W, H);
      else if (s.kind === 'line') this.line(g, s, c, W, H);
      else if (s.kind === 'note') this.note(g, s, c, W, H);
      else if (s.kind === 'arrow') this.arrow(g, s, c, W, H);
      else if (s.kind === 'box') this.box(g, s, c, W, H);
      else if (s.kind === 'vline') this.vline(g, s, c, W, H);
      else if (s.kind === 'path') this.path(g, s, c, W, H);
      else this.edge(g, s, c, W, H);
    }
    g.restore();
  }
  /** Text on a small dark plate, so it reads over candles. Returns the plate's width. */
  plate(g, text, x, y, c, W) {
    const w = Math.ceil(g.measureText(text).width) + 10, left = Math.max(2, Math.min(W - w - 2, x));
    g.fillStyle = 'rgba(0,0,0,0.82)'; g.fillRect(left, y - 9, w, 18);
    g.strokeStyle = fade(c, 0.7); g.lineWidth = 1; g.strokeRect(left + 0.5, y - 8.5, w - 1, 17);
    g.fillStyle = c; g.fillText(text, left + 5, y + 0.5);
    return w;
  }
  zone(g, s, c, W, H) {
    const a = this.y(s.p1), b = this.y(s.p2);
    if (a == null || b == null) return;
    const top = Math.min(a, b), h = Math.abs(a - b);
    if (top > H || top + h < 0) return this.edge(g, { price: top > H ? Math.max(s.p1, s.p2) : Math.min(s.p1, s.p2), text: s.text || 'zone' }, c, W, H);      // the whole band is off screen
    g.fillStyle = fade(c, 0.1); g.fillRect(0, top, W, h);
    g.strokeStyle = fade(c, 0.55); g.lineWidth = 1; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(0, Math.round(top) + 0.5); g.lineTo(W, Math.round(top) + 0.5); g.moveTo(0, Math.round(top + h) + 0.5); g.lineTo(W, Math.round(top + h) + 0.5); g.stroke(); g.setLineDash([]);
    if (s.text) this.plate(g, s.text, 8, Math.max(12, Math.min(H - 12, top + 12)), c, W);
  }
  line(g, s, c, W, H) {
    const x1 = this.x(s.t1), y1 = this.y(s.p1), x2 = this.x(s.t2), y2 = this.y(s.p2);
    if ([x1, y1, x2, y2].some((v) => v == null)) return;
    let ex = x2, ey = y2;
    if (s.extend && x2 > x1) { ex = Math.max(x2, W); ey = y1 + (y2 - y1) * (ex - x1) / (x2 - x1); }
    g.strokeStyle = c; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    if (ex !== x2) { g.setLineDash([5, 4]); g.beginPath(); g.moveTo(x2, y2); g.lineTo(ex, ey); g.stroke(); g.setLineDash([]); }
    g.fillStyle = c; for (const [x, y] of [[x1, y1], [x2, y2]]) { g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill(); }
    if (s.text) this.plate(g, s.text, x2 + 8, Math.max(12, Math.min(H - 12, y2 + (y2 <= y1 ? -14 : 14))), c, W);
  }
  note(g, s, c, W, H) {
    const x = this.x(s.t), y = this.y(s.p);
    if (x == null || y == null || x < -6 || x > W + 6) return;                      // scrolled out of view sideways
    if (y < 0 || y > H) return this.edge(g, { price: s.p, text: s.text }, c, W, H);
    // the plate sits up and to the right of its point, or to the left near the right-hand edge, where the chart's own line labels live
    const text = s.text || 'note', w = Math.ceil(g.measureText(text).width) + 10, left = x > W * 0.62;
    const px = left ? x - 12 - w : x + 12, py = Math.max(12, y - 22);
    g.strokeStyle = fade(c, 0.7); g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(left ? px + w - 4 : px + 4, py + 8); g.stroke();
    g.fillStyle = c; g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill();
    this.plate(g, text, px, py, c, W);
  }
  /** An arrow at one candle, with its label on the far side of the shaft. */
  arrow(g, s, c, W, H) {
    const x = this.x(s.t), y = this.y(s.p);
    if (x == null || y == null || x < -6 || x > W + 6) return;                      // scrolled out of view sideways
    if (y < 0 || y > H) return this.edge(g, { price: s.p, text: s.text }, c, W, H);
    const d = s.dir === 'up' ? 1 : -1, tip = y + d * 5, tail = y + d * 26;            // 'up' sits under the candle and points up at it
    g.strokeStyle = c; g.fillStyle = c; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x, tail); g.lineTo(x, tip + d * 6); g.stroke();
    g.beginPath(); g.moveTo(x, tip); g.lineTo(x - 4.5, tip + d * 8); g.lineTo(x + 4.5, tip + d * 8); g.closePath(); g.fill();
    if (s.text) { const w = Math.ceil(g.measureText(s.text).width) + 10; this.plate(g, s.text, x - w / 2, Math.max(11, Math.min(H - 11, tail + d * 11)), c, W); }
  }
  box(g, s, c, W, H) {
    const x1 = this.x(s.t1), x2 = this.x(s.t2), a = this.y(s.p1), b = this.y(s.p2);
    if ([x1, x2, a, b].some((v) => v == null)) return;
    const left = Math.min(x1, x2), w = Math.max(2, Math.abs(x2 - x1)), top = Math.min(a, b), h = Math.max(2, Math.abs(a - b));
    if (left > W || left + w < 0) return;                                           // scrolled out of view sideways
    if (top > H || top + h < 0) return this.edge(g, { price: top > H ? Math.max(s.p1, s.p2) : Math.min(s.p1, s.p2), text: s.text || 'box' }, c, W, H);
    g.fillStyle = fade(c, 0.1); g.fillRect(left, top, w, h);
    g.strokeStyle = fade(c, 0.85); g.lineWidth = 1; g.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(w), Math.round(h));
    if (s.text) this.plate(g, s.text, left + 4, top > 22 ? top - 11 : top + 12, c, W);
  }
  /** A pattern: straight lines through its points in order, a dot and a label on each, and its name beside the first. */
  path(g, s, c, W, H) {
    const pts = s.pts.map((q) => ({ x: this.x(q.t), y: this.y(q.p), text: q.text })).filter((q) => q.x != null && q.y != null);
    if (pts.length < 2 || pts.every((q) => q.x < 0) || pts.every((q) => q.x > W)) return;
    g.strokeStyle = c; g.lineWidth = 1.75;
    g.beginPath(); pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
    if (s.closed) { g.closePath(); g.fillStyle = fade(c, 0.08); g.fill(); }
    g.stroke();
    pts.forEach((q, i) => {
      g.fillStyle = c; g.beginPath(); g.arc(q.x, q.y, 3, 0, Math.PI * 2); g.fill();
      if (!q.text) return;
      // a label sits on the outside of its corner: above a peak, below a dip
      const prev = pts[i - 1] || pts[i + 1], next = pts[i + 1] || pts[i - 1], peak = q.y <= (prev.y + next.y) / 2;
      const w = Math.ceil(g.measureText(q.text).width) + 10;
      this.plate(g, q.text, q.x - w / 2, Math.max(11, Math.min(H - 11, q.y + (peak ? -15 : 15))), c, W);
    });
    if (s.text) { const a = pts[0], w = Math.ceil(g.measureText(s.text).width) + 10; this.plate(g, s.text, a.x - w - 8, Math.max(11, Math.min(H - 11, a.y)), c, W); }
  }
  vline(g, s, c, W, H) {
    const x = this.x(s.t);
    if (x == null || x < 0 || x > W) return;
    g.strokeStyle = fade(c, 0.8); g.lineWidth = 1; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, H); g.stroke(); g.setLineDash([]);
    if (s.text) this.plate(g, s.text, x + 5, 30, c, W);
  }
  /** A level too far above or below to be on screen: an arrow and its price at that edge. */
  edge(g, s, c, W, H) {
    if (s.price == null) return;
    const y = this.y(s.price);
    if (y == null || (y >= 0 && y <= H)) return;
    const up = y < 0, row = up ? this.stacked.up++ : this.stacked.down++;
    this.plate(g, (up ? '\u2191 ' : '\u2193 ') + fmt.price(+s.price, this.panel.dp) + (s.text ? '  ' + s.text : ''), W - 4, up ? 12 + row * 20 : H - 12 - row * 20, c, W);
  }
}

/* ==========================================================================
   The right-hand column for the market on the main chart:
     Key figures   bid and ask, day range, volume... whatever its feed gives
     Order book    best buy and sell orders, Kraken markets only
     Trades        each trade as it happens, Kraken markets only
   ========================================================================== */
import { CONFIG, PROXY_NOTE } from '../config.js';
import { h, fmt, dir, clamp, perFrame } from '../util.js';

const LEVELS = 11, KEEP = 40;

/* A dial: a 240-degree arc that fills from the low (0%) to the high (100%), with the figure in the middle. */
const NS = 'http://www.w3.org/2000/svg', R = 30, CX = 40, CY = 36, ARC = R * (240 * Math.PI / 180);
const svg = (tag, attrs) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const at = (deg) => [CX + R * Math.cos(deg * Math.PI / 180), CY + R * Math.sin(deg * Math.PI / 180)];
class Dial {
  constructor() {
    const [x0, y0] = at(150), [x1, y1] = at(390), d = 'M' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' A' + R + ' ' + R + ' 0 1 1 ' + x1.toFixed(2) + ' ' + y1.toFixed(2);
    this.val = svg('path', { d, class: 'd-val', 'stroke-dasharray': '0 ' + ARC });
    this.pic = svg('svg', { viewBox: '0 0 80 58', role: 'img' }); this.pic.append(svg('path', { d, class: 'd-track' }), this.val);
    this.num = h('span', { class: 'd-num num' }); this.lab = h('span', { class: 'd-lab' }); this.cap = h('span', { class: 'd-cap num' });
    this.el = h('div', { class: 'dial' }, h('div', { class: 'd-face' }, this.pic, this.num), this.lab, this.cap);
  }
  /** pos: 0 to 100, or null when there is nothing to show. */
  set(label, pos, caption) {
    const ok = pos != null && isFinite(pos);
    this.val.setAttribute('stroke-dasharray', (ok ? ARC * clamp(pos, 0, 100) / 100 : 0).toFixed(1) + ' ' + ARC.toFixed(1));
    this.num.replaceChildren(ok ? String(Math.round(pos)) : '\u2014', ok ? h('small', {}, '%') : '');
    this.lab.textContent = label; this.cap.textContent = caption;
    this.pic.setAttribute('aria-label', ok ? label + ': the price is ' + Math.round(pos) + ' percent of the way from the low to the high' : label + ': not available');
    this.el.classList.toggle('off', !ok);
  }
}

export class Depth {
  constructor(root, market, bus) {
    Object.assign(this, { root, market, bus, trades: [], book: null });
    this.figs = h('dl', { class: 'figs' });
    this.day = new Dial(); this.hourDial = new Dial(); this.hour = null;
    this.dials = h('div', { class: 'dials' }, this.day.el, this.hourDial.el);
    this.figSub = h('span', { class: 'p-sub' });
    const side = (cls) => Array.from({ length: LEVELS }, () => { const r = { px: h('span', { class: 'num px' }), qty: h('span', { class: 'num' }), sum: h('span', { class: 'num dim' }) }; r.el = h('div', { class: 'lvl ' + cls }, r.px, r.qty, r.sum); return r; });
    this.asks = side('ask'); this.bids = side('bid');
    this.spread = h('div', { class: 'spread num' });
    this.tradeList = h('div', { class: 'trades' });
    this.bookWrap = h('div', { class: 'book-wrap' },
      h('header', { class: 'p-head' }, h('h2', {}, 'Order book'), this.bookSub = h('span', { class: 'p-sub' })),
      h('div', { class: 'book' }, h('div', { class: 'cols' }, h('span', {}, 'Price'), h('span', {}, 'Size'), h('span', {}, 'Total')),
        h('div', { class: 'side asks' }, this.asks.map((r) => r.el)), this.spread, h('div', { class: 'side bids' }, this.bids.map((r) => r.el))),
      h('header', { class: 'p-head' }, h('h2', {}, 'Trades'), h('span', { class: 'p-sub' }, 'newest first')),
      h('div', { class: 'cols t' }, h('span', {}, 'Time'), h('span', {}, 'Price'), h('span', {}, 'Size')), this.tradeList);
    this.none = h('p', { class: 'empty' });
    this.proxy = h('p', { class: 'proxy' });
    this.bookWrap.prepend(this.proxy);
    root.replaceChildren(h('header', { class: 'p-head' }, h('h2', {}, 'Key figures'), this.figSub), this.dials, this.figs, this.bookWrap, this.none);

    this.paintFigs = perFrame(() => this.drawFigs());
    this.paintBook = perFrame(() => this.drawBook());
    this.paintTrades = perFrame(() => this.drawTrades());
    bus.on('quote', (id) => { if (id === this.id || id === 'X:xau' || id === 'X:silver') this.paintFigs(); });
    bus.on('rates', () => this.paintFigs());
    bus.on('k:book', (b) => { if (this.k && b.symbol === this.k.sym) { this.book = b; this.paintBook(); } });
    bus.on('catalogue', () => { if (this.id) this.show(this.id); });
    bus.on('k:trade', (t) => this.onTrades(t));
    bus.on('k:state', (s) => { if (s !== 'live') { this.book = null; this.paintBook(); } });
  }

  /** The Kraken market whose book is shown: the market itself, or its live stand-in (gold shows the PAX Gold token's book). */
  bookFor(m) {
    if (m.feed === 'kraken') return m.missing ? null : m;
    const p = m.proxy && this.market.get(m.proxy);
    return p && !p.missing ? p : null;
  }
  show(id) {
    const m = this.market.get(id);
    if (!m) return;
    const k = this.bookFor(m);
    if (k !== this.k) {                                          // only touch the subscriptions when the book itself changes
      if (this.k) { this.market.kraken.drop('book', this.k.sym, CONFIG.bookDepth); this.market.kraken.drop('trade', this.k.sym); }
      if (k) { this.market.kraken.want('book', k.sym, CONFIG.bookDepth); this.market.kraken.want('trade', k.sym); }
      this.trades = []; this.book = null;
    }
    if (!this.m || this.m.id !== m.id) { this.hour = null; this.hourWhy = ''; }
    this.m = m; this.id = m.id; this.k = k;
    this.bookWrap.hidden = !k; this.none.hidden = !!k;
    this.figSub.textContent = m.ticker;
    if (k) { this.bookSub.textContent = k.sym + ' on Kraken'; this.proxy.hidden = k === m; this.proxy.textContent = k === m ? '' : PROXY_NOTE[k.id] || 'Live stand-in market on Kraken: ' + k.name + '.'; }
    else this.none.textContent = m.feed === 'tv' ? 'This market is chart only. There is no free number feed for it, so the chart panel shows TradingView\u2019s chart.' : 'No order book here: this market\u2019s feed gives prices only. Kraken markets (crypto, EUR/USD, GBP/USD, tokenised shares) show a live book and trades.';
    this.drawFigs(); this.drawBook(); this.drawTrades();
  }

  /** The chart tells us the current hour's high and low (or null on timeframes longer than an hour). */
  setHour(id, range, why) { if (id === this.id) { this.hour = range; this.hourWhy = why; this.paintFigs(); } }

  drawDials() {
    const m = this.m, q = this.market.quote(m.id) || {}, p = (v) => fmt.price(v, m.dp);
    const mixed = m.spot && !m.spotCandles;                      // silver: spot price against the candle feed's range would mix two instruments
    this.dials.hidden = m.feed === 'tv' || m.feed === 'ref' || mixed;
    this.hourDial.el.title = m.spotCandles ? 'From 5-minute samples of the spot price, so the true high and low of the hour can be a little wider.' : '';
    const pos = (lo, hi) => (q.last != null && lo != null && hi != null && hi > lo ? clamp((q.last - lo) / (hi - lo) * 100, 0, 100) : null);       // a price a tick outside a range that has not caught up yet still reads 0 or 100
    const lo = mixed ? null : q.low, hi = mixed ? null : q.high;
    this.day.set(m.feed === 'kraken' ? '24h range' : 'Day range', pos(lo, hi), lo != null && hi != null ? p(lo) + ' \u2013 ' + p(hi) : 'waiting');
    const hr = mixed ? null : this.hour;
    this.hourDial.set('Hour range', hr ? pos(hr[1], hr[0]) : null, hr ? p(hr[1]) + ' \u2013 ' + p(hr[0]) : this.hourWhy || 'waiting');
  }

  /* ---- key figures -------------------------------------------------------------- */
  drawFigs() {
    const m = this.m; if (!m) return;
    this.drawDials();
    const q = this.market.quote(m.id) || {}, p = (v) => fmt.price(v, m.dp), rows = [];
    const add = (k, v, cls) => { if (v != null && v !== '') rows.push(h('div', { class: 'fig' }, h('dt', {}, k), h('dd', { class: 'num ' + (cls || '') }, v))); };
    const range = (k, lo, hi) => {
      if (lo == null || hi == null) return;
      const pos = q.last != null && hi > lo ? clamp((q.last - lo) / (hi - lo) * 100, 0, 100) : null;
      rows.push(h('div', { class: 'fig wide' }, h('dt', {}, k), h('dd', { class: 'num' }, h('span', {}, p(lo)), h('span', { class: 'range', style: pos == null ? '' : '--p:' + pos.toFixed(1) + '%' }), h('span', {}, p(hi)))));
    };
    if (m.feed === 'kraken') {
      add('Bid', q.bid != null ? p(q.bid) : null, 'up'); add('Ask', q.ask != null ? p(q.ask) : null, 'down');
      add('Spread', q.spread != null ? fmt.price(q.ask - q.bid, m.dp) + '  (' + q.spread.toFixed(q.spread < 0.1 ? 3 : 2) + '%)' : null, q.wide ? 'warn' : '');
      add('24h change', q.pct != null ? fmt.signed(q.chg, m.dp) + '  ' + fmt.pct(q.pct) : null, dir(q.pct));
      range('24h range', q.low, q.high);
      add('24h volume', q.vol != null ? fmt.compact(q.vol) + ' ' + m.sym.split('/')[0].replace(/x$/, '') : null);
      add('24h turnover', q.vol != null && q.vwap ? '$' + fmt.compact(q.vol * q.vwap) : null);
      add('24h average price', q.vwap ? p(q.vwap) : null);
    } else if (m.feed === 'xaus') {
      add('Change today', q.pct != null ? (q.chg != null ? fmt.signed(q.chg, m.dp) + '  ' : '') + fmt.pct(q.pct) : null, dir(q.pct));
      if (q.pctFrom === 'feed') add('', 'day move taken from the candle feed', 'dim small');
      add(m.spotCandles ? 'Previous close' : 'Previous session', q.prev != null ? p(q.prev) : null);
      add('Open', q.open != null ? p(q.open) : null);
      if (m.spot && !m.spotCandles) range('Day range (candle feed)', q.feedLow, q.feedHigh); else range('Day range', q.low, q.high);
      range('52-week range', q.low52, q.high52);
      const gold = (this.market.quote('X:xau') || {}).last, silver = (this.market.quote('X:silver') || {}).last;
      if (m.spot && q.last != null) {                             // what an ounce and a gram cost in pounds and euros
        const gbp = this.market.cross('USD', 'GBP'), eur = this.market.cross('USD', 'EUR');
        if (gbp) { add('Per ounce in pounds', '\u00a3' + fmt.price(q.last * gbp, m.dp)); add('Per gram in pounds', '\u00a3' + fmt.price(q.last * gbp / 31.1034768, 2)); }
        if (eur) add('Per ounce in euros', '\u20ac' + fmt.price(q.last * eur, m.dp));
        if (gold && silver) add('Gold to silver ratio', (gold / silver).toFixed(2));
      }
      add('Price as of', q.ts ? fmt.clock(q.ts) + '  (' + fmt.ago(q.ts) + ' ago)' : null, q.stale ? 'warn' : '');
    } else if (m.feed === 'ref') {
      add('1 ' + m.base, q.last != null ? p(q.last) + ' ' + m.quote : null);
      add('1 ' + m.quote, q.last ? fmt.price(1 / q.last, m.quote === 'JPY' ? 6 : 5) + ' ' + m.base : null);
      add('Rate as of', q.ts ? fmt.clock(q.ts) + '  (' + fmt.ago(q.ts) + ' ago)' : null);
    }
    if (!rows.length && m.feed !== 'tv') rows.push(h('div', { class: 'fig wide' }, h('dt', {}, 'Waiting for the first price\u2026')));
    this.figs.replaceChildren(...rows);
    this.figs.hidden = !rows.length;
  }

  /* ---- order book ------------------------------------------------------------------ */
  drawBook() {
    if (!this.k) return;
    const b = this.book, m = this.k;
    const asks = b ? b.asks.slice(0, LEVELS) : [], bids = b ? b.bids.slice(0, LEVELS) : [];
    const total = (rows) => { let s = 0; return rows.map(([price, qty]) => [price, qty, (s += qty)]); };
    const a = total(asks), d = total(bids), max = Math.max(a.length ? a[a.length - 1][2] : 0, d.length ? d[d.length - 1][2] : 0) || 1;
    const fill = (els, rows) => els.forEach((r, i) => {
      const row = rows[i];
      r.px.textContent = row ? fmt.price(row[0], m.dp) : ''; r.qty.textContent = row ? fmt.qty(row[1]) : ''; r.sum.textContent = row ? fmt.qty(row[2]) : '';
      r.el.style.setProperty('--w', row ? (row[2] / max * 100).toFixed(1) + '%' : '0%');
    });
    fill(this.asks, a); fill(this.bids, d);                     // asks are laid out bottom-up in CSS, so the best ask sits against the spread
    if (asks.length && bids.length) {
      const gap = asks[0][0] - bids[0][0], mid = (asks[0][0] + bids[0][0]) / 2;
      this.spread.replaceChildren(h('span', {}, 'Spread'), h('span', {}, fmt.price(gap, m.dp)), h('span', { class: 'dim' }, (gap / mid * 100).toFixed(gap / mid < 0.001 ? 4 : 2) + '%'));
    } else this.spread.replaceChildren(h('span', { class: 'dim' }, this.market.kraken.state === 'live' ? 'Waiting for the book\u2026' : 'Kraken feed is offline. Reconnecting\u2026'));
  }

  /* ---- trades ------------------------------------------------------------------------- */
  onTrades(t) {
    if (!this.k) return;
    const mine = t.trades.filter((x) => x.symbol === this.k.sym);
    if (!mine.length) return;
    if (t.snapshot) this.trades = [];
    for (const x of mine) this.trades.unshift({ side: x.side, price: x.price, qty: x.qty, ts: Date.parse(x.timestamp) || Date.now() });
    this.trades.sort((x, y) => y.ts - x.ts);
    this.trades.length = Math.min(this.trades.length, KEEP);
    this.paintTrades();
  }
  drawTrades() {
    if (!this.k) return;
    if (!this.trades.length) { this.tradeList.replaceChildren(h('p', { class: 'empty' }, 'No trades yet. Quiet markets can go minutes between them.')); return; }
    this.tradeList.replaceChildren(...this.trades.map((t) => h('div', { class: 'trade ' + (t.side === 'buy' ? 'up' : 'down') },
      h('span', { class: 'num dim' }, fmt.clock(t.ts)), h('span', { class: 'num px' }, fmt.price(t.price, this.k.dp)), h('span', { class: 'num' }, fmt.qty(t.qty)))));
  }
}

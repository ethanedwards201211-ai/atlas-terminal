/* ==========================================================================
   The market engine: one list of every market, one latest quote for each,
   and the rules for which feed answers what.

   Panels never talk to a feed. They ask this for a market or a quote, tell it
   what they are watching, and listen on the bus:
     quote      a market's numbers changed            (detail: market id)
     catalogue  the list of markets grew or changed
     feed       a feed went up, down or stale
   ========================================================================== */
import { CONFIG, SEED, TIMEFRAMES, FX_MATRIX } from './config.js';
import { Kraken, isToken } from './feeds/kraken.js';
import { Xaus, regroup, sampleBars } from './feeds/xaus.js';
import { fmt } from './util.js';

const WEEK = 604800, MONDAY = 345600;     // 1 Jan 1970 was a Thursday: Monday is four days on
const pctOf = (now, then) => (now != null && then ? (now - then) / then * 100 : null);

export class Market {
  constructor(bus) {
    this.bus = bus;
    this.kraken = new Kraken(bus);
    this.xaus = new Xaus();
    this.list = new Map();            // id -> market
    this.bySym = new Map();           // Kraken symbol -> market
    this.quotes = new Map();          // id -> latest numbers
    this.rates = null;                // currency table: units of each currency per 1 US dollar
    this.ratesAt = 0;
    this.feeds = { kraken: { state: 'wait', note: 'Connecting' }, xaus: { state: 'wait', note: 'First request pending' }, news: { state: 'wait', note: 'First request pending' } };
    this.sparks = new Map();          // id -> time of the last sparkline fetch
    this.sparkWanted = new Set();
    this.watched = new Set();
    this.health = new Map();          // source name -> { ok, at, note }: what the Feed status report shows
    this.refused = new Set();         // markets Kraken would not subscribe
    for (const m of SEED) this.add({ ...m });

    bus.on('k:ticker', (d) => this.onTicker(d));
    bus.on('k:instruments', (pairs) => this.onInstruments(pairs));
    bus.on('k:reject', (r) => { this.refused.add((r.symbol || '?') + ': ' + r.error); const m = this.bySym.get(r.symbol); if (m && !(this.quote(m.id) || {}).last) this.patch(m.id, { failed: true }); });      // Kraken refused this market: show it as OFF, not as waiting
    bus.on('k:state', (s) => {
      this.setFeed('kraken', s === 'live' ? 'ok' : s === 'down' ? 'down' : 'wait', s === 'live' ? 'Live' : s === 'down' ? 'Offline. Reconnecting' : 'Connecting');
      if (s === 'down') for (const m of this.bySym.values()) { const q = this.quote(m.id); if (q && q.last != null && !q.stale) this.patch(m.id, { stale: true }); else if (q || this.watched.has(m.id)) this.bus.emit('quote', m.id); }
    });
  }

  /* ---- the list ---------------------------------------------------------- */
  add(m) { this.list.set(m.id, m); if (m.feed === 'kraken') this.bySym.set(m.sym, m); return m; }
  get(id) { return this.list.get(id) || null; }
  quote(id) { return this.quotes.get(id) || null; }
  patch(id, fields) { const q = Object.assign(this.quotes.get(id) || { id }, fields); this.quotes.set(id, q); this.bus.emit('quote', id); return q; }
  /** Record how the last call to a source went. */
  mark(name, ok, note) { this.health.set(name, { ok, at: Date.now(), note: note || '' }); }
  /** Everything known about every source, for the Feed status report: [{ name, ok (true, false, or null for waiting), note }]. */
  report() {
    const k = this.kraken, age = (ms) => (ms ? fmt.ago(ms) + ' ago' : 'never');
    const rows = [{ name: 'Kraken live socket', ok: k.state === 'live' ? true : k.state === 'down' ? false : null,
      note: (k.state === 'live' ? 'connected' : k.state === 'down' ? 'not connected, retrying' : 'connecting') + '; ' + k.msgCount + ' messages; last one ' + age(k.lastHeard) + '; ' + k.pairs.size + ' markets listed; ' + k.wanted.size + ' subscriptions' + (k.pairs.size && !k.tokensListed ? '; the market list came without tokenised shares' : '') }];
    if (this.refused.size) rows.push({ name: 'Kraken refused', ok: false, note: [...this.refused].slice(0, 12).join(' | ') });
    for (const [name, v] of this.health) rows.push({ name, ok: v.ok, note: (v.note ? v.note + '; ' : '') + age(v.at) });
    return rows;
  }
  setFeed(name, state, note) { const f = this.feeds[name]; if (f.state === state && f.note === note) return; this.feeds[name] = { state, note, at: Date.now() }; this.bus.emit('feed', name); }

  /** The label shown beside a price: where it came from and how fresh it is. */
  tag(m, q) {
    if (m.feed === 'tv') return 'CHART';
    if (!q || q.last == null) { const f = this.feeds[m.feed === 'kraken' ? 'kraken' : 'xaus'].state; return f === 'down' || (q && q.failed) ? 'OFF' : 'WAIT'; }
    return q.stale ? 'OLD' : q.wide ? 'WIDE' : m.tag || (m.feed === 'kraken' ? 'LIVE' : 'DELAYED');
  }
  dp(m, v) { return m.dp != null ? m.dp : undefined; }

  /** What a market can show: its own candles, which timeframes, an order book. */
  can(m) {
    const all = TIMEFRAMES.map((t) => t.id);
    if (m.feed === 'kraken') return { candles: true, tfs: all, book: true };
    if (m.feed === 'xaus') return { candles: true, tfs: m.spotCandles ? ['5m', '15m', '1h', '1D', '1W'] : all, book: false };
    return { candles: false, tfs: all, book: false };
  }

  onInstruments(pairs) {
    for (const [sym, p] of pairs) {
      const known = this.bySym.get(sym);
      if (known) { known.dp = p.dp; known.qtyDp = p.qtyDp; continue; }
      if (p.quote !== 'USD') continue;                          // keep the list to dollar markets
      const tokenized = isToken(sym);                           // xStocks are named like AAPLx
      const base = tokenized ? p.base.slice(0, -1) : p.base;
      this.add({ id: 'K:' + sym, feed: 'kraken', sym, ticker: tokenized ? base : base + 'USD', name: tokenized ? base + ' (tokenised share)' : base, cls: tokenized ? 'stock' : 'crypto', tokenized, tag: tokenized ? 'TOKEN' : undefined, tv: tokenized ? base : 'KRAKEN:' + base + 'USD', aliases: [base.toLowerCase(), sym.toLowerCase()], dp: p.dp, qtyDp: p.qtyDp, extra: true });
    }
    const tokens = [...pairs.keys()].some(isToken);
    for (const m of this.list.values()) if (m.feed === 'kraken') m.missing = !pairs.has(m.sym) && (tokens || !m.tokenized);
    this.bus.emit('catalogue');
  }

  /* ---- finding a market from typed text ----------------------------------- */
  search(text, limit = 8) {
    const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!t) return [];
    const hits = [];
    for (const m of this.list.values()) {
      if (m.missing) continue;
      const tick = m.ticker.toLowerCase(), name = m.name.toLowerCase(), al = m.aliases || [];
      let s = 0;
      if (tick === t || al.includes(t)) s = 100; else if (tick.startsWith(t)) s = 70; else if (al.some((a) => a.startsWith(t))) s = 60; else if (name.startsWith(t)) s = 50; else if (name.includes(t) || tick.includes(t)) s = 20;
      if (s) hits.push([s - (m.extra ? 5 : 0), m]);
    }
    return hits.sort((a, b) => b[0] - a[0]).slice(0, limit).map((x) => x[1]);
  }
  resolve(text) { return this.search(text, 1)[0] || null; }

  /* ---- live prices --------------------------------------------------------- */
  watch(id) { const m = this.get(id); if (m && m.feed === 'kraken') { this.kraken.want('ticker', m.sym); this.watched.add(id); } }
  unwatch(id) { const m = this.get(id); if (m && m.feed === 'kraken') this.kraken.drop('ticker', m.sym); }
  /** Ask for the small 24-hour line on a Kraken row. They are fetched one at a time, slowly. */
  wantSpark(id) { const m = this.get(id); if (m && m.feed === 'kraken') this.sparkWanted.add(id); }

  onTicker(d) {
    const m = this.bySym.get(d.symbol);
    if (!m) return;
    const mid = d.bid && d.ask ? (d.bid + d.ask) / 2 : null;
    const spread = mid ? (d.ask - d.bid) / mid * 100 : null, wide = spread != null && spread > CONFIG.wideSpreadPct;
    let last = d.last, chg = d.change, pct = d.change_pct;
    if (m.cls === 'fx' && mid && !wide) {                       // currency pairs trade rarely here: the middle of a tight bid and ask is the better price
      const then = d.last - d.change;
      last = mid; chg = mid - then; pct = pctOf(mid, then);
    }
    this.patch(m.id, { last, bid: d.bid, ask: d.ask, bidQty: d.bid_qty, askQty: d.ask_qty, chg, pct, high: d.high, low: d.low, vol: d.volume, vwap: d.vwap, spread, wide, ts: Date.now(), stale: false });
  }

  /* ---- start everything ---------------------------------------------------- */
  start() {
    this.kraken.connect();
    const every = (ms, fn) => { fn(); setInterval(() => { if (!document.hidden) fn(); }, ms); };
    every(CONFIG.spotEveryMs, () => this.pollSpot());
    every(600_000, () => this.pollGold());
    every(300_000, () => this.pollGoldLine());
    this.delayed = [...this.list.values()].filter((m) => m.feed === 'xaus' && !m.spotCandles);
    this.cycleDelayed(true);
    setInterval(() => { if (!document.hidden) this.cycleDelayed(false); }, Math.max(8000, CONFIG.delayedEveryMs / Math.max(1, this.delayed.length)));
    setInterval(() => this.nextSpark(), 1400);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { this.pollSpot(); this.kraken.connect(); } });
  }

  /* ---- xaus.com: spot ------------------------------------------------------ */
  async pollSpot() {
    try {
      const s = await this.xaus.spot();
      this.rates = s.rates ? { USD: 1, ...s.rates } : this.rates;
      this.ratesAt = s.asOf;
      for (const m of this.list.values()) {
        if (m.feed === 'xaus' && m.spot) {
          const v = s[m.spot], q = this.quote(m.id) || {};
          if (v == null) continue;
          const f = { last: v, ts: s.asOf, stale: s.stale };
          if (m.spotCandles) {                                  // gold: change against yesterday's spot close; widen today's range as it moves
            f.chg = q.prev != null ? v - q.prev : null; f.pct = pctOf(v, q.prev);
            if (q.high != null) f.high = Math.max(q.high, v);
            if (q.low != null) f.low = Math.min(q.low, v);
          }
          this.patch(m.id, f);
        } else if (m.feed === 'ref' && this.rates) {
          const v = this.cross(m.base, m.quote);
          if (v != null) this.patch(m.id, { last: v, ts: s.asOf, stale: s.stale });
        }
      }
      this.setFeed('xaus', s.stale ? 'stale' : 'ok', s.stale ? 'The source says its price is old' : 'Spot every 30 s');
      this.mark('xaus.com spot: gold, silver, currency table', !s.stale, (s.stale ? 'the source flags its price as old; ' : '') + 'gold ' + s.gold + ', silver ' + s.silver + ', ' + (s.rates ? Object.keys(s.rates).length + ' currencies' : 'no currency table'));
      this.bus.emit('rates');
    } catch (err) {
      this.setFeed('xaus', 'down', 'Offline: ' + err.message);
      this.mark('xaus.com spot: gold, silver, currency table', false, err.message);
      for (const m of this.list.values()) if ((m.feed === 'xaus' && m.spot) || m.feed === 'ref') { const q = this.quote(m.id); this.patch(m.id, q && q.last != null ? { stale: true } : { failed: true }); }
    }
  }
  /** How many of `quote` one `base` buys, from the reference table. */
  cross(base, quote) { const r = this.rates; return r && r[base] && r[quote] ? r[quote] / r[base] : null; }
  matrix() { return { codes: FX_MATRIX.filter((c) => this.rates && this.rates[c]), at: this.ratesAt }; }

  /** Gold's previous close, today's range and 52-week range, from its daily spot history. */
  async pollGold() {
    try {
      const g = await this.xaus.goldHistory(), today = g.bars[g.bars.length - 1], q = this.quote('X:xau') || {};
      const f = { prev: g.prev, high52: g.high52, low52: g.low52 };
      if (today) { f.high = Math.max(today.high, q.last == null ? today.high : q.last); f.low = Math.min(today.low, q.last == null ? today.low : q.last); }
      if (q.last != null) { f.chg = g.prev != null ? q.last - g.prev : null; f.pct = pctOf(q.last, g.prev); }
      this.patch('X:xau', f);
      this.mark('xaus.com gold daily history', true, g.bars.length + ' days');
    } catch (err) { this.mark('xaus.com gold daily history', false, err.message); }      // the row keeps its price and simply shows no change figure
  }
  async pollGoldLine() {
    try {
      const pts = await this.xaus.intraday(), day = pts.filter((p) => p.t > pts[pts.length - 1].t - 86400), step = Math.max(1, Math.floor(day.length / 48));
      this.patch('X:xau', { spark: day.filter((p, i) => i % step === 0 || i === day.length - 1).map((p) => p.p) });
      this.mark('xaus.com gold 5-minute samples', true, pts.length + ' samples');
    } catch (err) { this.mark('xaus.com gold 5-minute samples', false, err.message); }
  }

  /* ---- xaus.com: delayed quotes, one market at a time ---------------------- */
  async cycleDelayed(all) {
    if (this.cycling) return;
    this.cycling = true;
    try {
      const batch = all ? this.delayed : [this.delayed[(this.turn = ((this.turn || 0) + 1) % this.delayed.length)]];
      for (const m of batch) { if (m) await this.refreshDelayed(m); }
    } finally { this.cycling = false; }
  }
  async refreshDelayed(m) {
    try {
      const d = await this.xaus.quote(m.sym), pct = pctOf(d.last, d.prev);
      if (m.spot) this.patch(m.id, { pct, feedHigh: d.high, feedLow: d.low, feedLast: d.last, spark: d.spark, pctFrom: 'feed' });   // silver: keep the spot price, borrow the day's move from the candle feed
      else this.patch(m.id, { last: d.last, prev: d.prev, chg: d.prev != null ? d.last - d.prev : null, pct, open: d.open, high: d.high, low: d.low, ts: d.ts, spark: d.spark, stale: false, failed: false });
      this.mark('xaus.com candles: ' + m.sym, true, 'last ' + d.last);
    } catch (err) {
      this.mark('xaus.com candles: ' + m.sym, false, err.message);
      const q = this.quote(m.id);
      if (q && q.last != null) this.patch(m.id, { stale: true }); else this.patch(m.id, { failed: true });
    }
  }

  /* ---- Kraken: the small 24-hour lines -------------------------------------- */
  async nextSpark() {
    if (document.hidden || this.sparkBusy || this.kraken.state !== 'live') return;
    const now = Date.now();
    const id = [...this.sparkWanted].find((x) => now - (this.sparks.get(x) || 0) > CONFIG.sparkEveryMs && !(this.get(x) || {}).missing);
    if (!id) return;
    const m = this.get(id);
    this.sparks.set(id, now); this.sparkBusy = true;
    try { const bars = await this.kraken.history(m.sym, 60, m.tokenized); this.patch(id, { spark: bars.slice(-25).map((b) => b.close) }); this.mark('Kraken candle history (row lines)', true, m.sym + ', ' + bars.length + ' candles'); }
    catch (err) { this.sparks.set(id, now - CONFIG.sparkEveryMs + 120_000); this.mark('Kraken candle history (row lines)', false, m.sym + ': ' + err.message); }                  // try again in two minutes
    finally { this.sparkBusy = false; }
  }

  /* ---- candles --------------------------------------------------------------- */
  /** { bars, note, live } where live says how the last candle keeps moving: 'ws' (Kraken), 'spot' (gold), 'poll' (re-fetch). */
  async history(id, tfId) {
    const m = this.get(id), name = 'Chart candles, last request';
    try { const res = await this.candles(id, tfId); this.mark(name, res.bars.length > 0, (m ? m.ticker : id) + ' ' + tfId + ': ' + res.bars.length + ' candles'); return res; }
    catch (err) { this.mark(name, false, (m ? m.ticker : id) + ' ' + tfId + ': ' + err.message); throw err; }
  }
  async candles(id, tfId) {
    const m = this.get(id), tf = TIMEFRAMES.find((t) => t.id === tfId);
    if (!m || !tf) throw new Error('Unknown market');
    if (m.feed === 'kraken') return { bars: await this.kraken.history(m.sym, tf.kraken, m.tokenized), live: 'ws', note: m.tokenized ? 'Token price on Kraken, live' : 'Kraken, live' };
    if (m.feed === 'xaus' && m.spotCandles) {
      if (tf.sec >= 86400) { const g = await this.xaus.goldHistory(); return { bars: tf.id === '1W' ? regroup(g.bars, WEEK, MONDAY) : g.bars, live: 'spot', note: 'Spot, daily closes from xaus.com' }; }
      return { bars: sampleBars(await this.xaus.intraday(), tf.sec), live: 'spot', note: 'Spot, built from 5-minute samples (xaus.com), last 48 hours. Wicks between samples are not captured.' };
    }
    if (m.feed === 'xaus') {
      const [interval, range] = tf.xaus;
      let { bars } = await this.xaus.chart(m.sym, interval, range);
      if (tf.xausGroup) bars = regroup(bars, tf.sec);
      return { bars, live: 'poll', note: m.note || (m.spot ? 'Candles are xaus.com\u2019s candle feed, which can sit apart from the spot price in the header. The dotted line marks spot.' : 'Candles from xaus.com. The source does not say how delayed they are.') };
    }
    throw new Error('This market has no candle feed of its own');
  }
  /** Start of the candle that holds `sec`, for a timeframe. */
  bucket(tf, sec) { return tf.id === '1W' ? Math.floor((sec - MONDAY) / WEEK) * WEEK + MONDAY : Math.floor(sec / tf.sec) * tf.sec; }

  /* ---- movers ------------------------------------------------------------------ */
  /** Kraken's dollar markets ranked by their move since 00:00 UTC. Thin markets are left out. */
  async movers() {
    let all;
    try { all = await this.kraken.allTickers(); this.mark('Kraken all-market prices (movers)', true, Object.keys(all).length + ' markets'); }
    catch (err) { this.mark('Kraken all-market prices (movers)', false, err.message); throw err; }
    const rows = [];
    for (const [key, t] of Object.entries(all)) {
      if (!key.endsWith('/USD')) continue;
      const last = +t.c[0], open = +t.o, turnover = +t.v[1] * +t.p[1];
      if (!(last > 0) || !(open > 0) || !(turnover >= 400_000)) continue;
      const base = key.slice(0, -4);
      if (/^(USDT|USDC|DAI|PYUSD|USDS|USDG|RLUSD|EUR|GBP|AUD|TUSD|FDUSD|USDE|EURT|EURC|USD1|USDD)$/.test(base)) continue;
      rows.push({ id: 'K:' + key, base, last, pct: (last - open) / open * 100, turnover });
    }
    rows.sort((a, b) => b.pct - a.pct);
    return { up: rows.slice(0, 8), down: rows.slice(-8).reverse(), count: rows.length };
  }
}

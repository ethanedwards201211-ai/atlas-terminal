/* ==========================================================================
   Kraken public market data. No account, no key.

   Live data comes over one WebSocket (wss://ws.kraken.com/v2):
     instrument  the list of every market, with its price precision
     ticker      best bid / ask, last price, 24 h change, day high and low
     ohlc        the candle now forming
     trade       every trade as it happens
     book        the order book, as a snapshot followed by changes
   Candle history comes from Kraken's REST API: through the local server, or
   straight from Kraken in the web edition (see direct.js).

   Callers say what they want with want() / drop(); this class keeps the
   socket alive, reconnects with a growing pause, and re-asks for everything
   after a reconnect. Events go out on the bus as k:ticker, k:ohlc, k:trade,
   k:book, k:instruments, k:state and k:reject.
   ========================================================================== */
import { CONFIG } from '../config.js';
import { api } from './direct.js';

const EXTRA = {                       // what each channel's subscribe message carries besides the symbols
  ticker: () => ({ event_trigger: 'bbo', snapshot: true }),      // bbo: update whenever the best bid or ask moves, not only on trades
  trade: () => ({ snapshot: true }),
  ohlc: (arg) => ({ interval: arg, snapshot: false }),
  book: (arg) => ({ depth: arg, snapshot: true }),
};
/** Tokenised shares are named like AAPLx/USD. */
export const isToken = (symbol) => /^[A-Z0-9.]+x\//.test(symbol);
const IDENTITY = { ticker: () => ({ event_trigger: 'bbo' }), trade: () => ({}), ohlc: (arg) => ({ interval: arg }), book: (arg) => ({ depth: arg }) };

export class Kraken {
  constructor(bus) {
    this.bus = bus;
    this.ws = null;
    this.state = 'idle';              // idle | connecting | live | down
    this.wanted = new Map();          // "channel|symbol|arg" -> { channel, symbol, arg, count, sent }
    this.pairs = new Map();           // symbol -> { base, quote, dp, qtyDp, status }
    this.books = new Map();           // symbol -> { bids: Map(price -> qty), asks: Map, depth }
    this.pause = 1000;
    this.lastHeard = 0;
    this.openedAt = 0;
    this.msgCount = 0;
    setInterval(() => this.watchdog(), 5000);
  }

  /* ---- connection ------------------------------------------------------- */
  connect() {
    if (this.ws && this.ws.readyState <= 1) return;
    this.setState('connecting');
    let ws;
    try { ws = new WebSocket(CONFIG.krakenWs); } catch (err) { return this.retry(); }
    this.ws = ws;
    ws.onopen = () => {
      this.pause = 1000; this.openedAt = this.lastHeard = Date.now();
      for (const w of this.wanted.values()) w.sent = false;
      this.send({ method: 'subscribe', params: { channel: 'instrument', include_tokenized_assets: true, snapshot: true } });
      setTimeout(() => this.flush(), 3600);          // if the market list never arrives, ask for prices anyway
      this.setState('live');
    };
    ws.onmessage = (ev) => { this.lastHeard = Date.now(); this.msgCount++; let m; try { m = JSON.parse(ev.data); } catch (e) { return; } this.handle(m); };
    ws.onclose = () => { if (this.ws === ws) { this.ws = null; this.retry(); } };
    ws.onerror = () => { try { ws.close(); } catch (e) { /* already closing */ } };
  }
  retry() {
    this.setState('down');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), this.pause);
    this.pause = Math.min(15000, this.pause * 1.8);
  }
  watchdog() {
    if (!this.ws || this.ws.readyState !== 1) return;
    if (Date.now() - this.lastHeard > 12000) { try { this.ws.close(); } catch (e) { /* reconnects via onclose */ } return; }
    this.send({ method: 'ping' });
  }
  setState(s) { if (s !== this.state) { this.state = s; this.bus.emit('k:state', s); } }
  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  /* ---- subscriptions ---------------------------------------------------- */
  /** Ask for a channel on a symbol. arg is the candle interval (minutes) or the book depth. Calls nest: drop() once per want(). */
  want(channel, symbol, arg = '') {
    const key = channel + '|' + symbol + '|' + arg;
    const w = this.wanted.get(key) || { channel, symbol, arg, count: 0, sent: false };
    w.count++; this.wanted.set(key, w);
    this.queueFlush();
  }
  drop(channel, symbol, arg = '') {
    const key = channel + '|' + symbol + '|' + arg, w = this.wanted.get(key);
    if (!w || --w.count > 0) return;
    this.wanted.delete(key);
    if (channel === 'book') this.books.delete(symbol);
    if (w.sent) this.send({ method: 'unsubscribe', params: { channel, symbol: [symbol], ...IDENTITY[channel](arg) } });
  }
  queueFlush() { if (!this.flushing) { this.flushing = true; setTimeout(() => { this.flushing = false; this.flush(); }, 30); } }
  flush() {
    if (!this.ws || this.ws.readyState !== 1) return;
    if (!this.pairs.size && Date.now() - this.openedAt < 3500) return;       // wait for the market list so we never ask for a market that isn't there
    const groups = new Map();
    for (const w of this.wanted.values()) {
      if (w.sent) continue;
      if (this.pairs.size && !this.pairs.has(w.symbol) && (this.tokensListed || !isToken(w.symbol))) { w.sent = true; this.bus.emit('k:reject', { channel: w.channel, symbol: w.symbol, error: 'Not listed on Kraken' }); continue; }
      const g = w.channel + '|' + w.arg;
      if (!groups.has(g)) groups.set(g, { channel: w.channel, arg: w.arg, symbols: [] });
      groups.get(g).symbols.push(w.symbol); w.sent = true;
    }
    for (const g of groups.values()) for (let i = 0; i < g.symbols.length; i += 40) {
      this.send({ method: 'subscribe', params: { channel: g.channel, symbol: g.symbols.slice(i, i + 40), ...EXTRA[g.channel](g.arg) } });
    }
  }

  /* ---- incoming messages ------------------------------------------------- */
  handle(m) {
    if (m.method === 'subscribe' && m.success === false) {
      this.bus.emit('k:reject', { channel: (m.result && m.result.channel) || '', symbol: m.symbol || (m.result && m.result.symbol) || (String(m.error).match(/[A-Za-z0-9.]+\/[A-Z]{3,5}/) || [''])[0], error: m.error || 'Refused' });
      return;
    }
    const ch = m.channel, data = m.data;
    if (!ch || !data) return;
    if (ch === 'ticker') { for (const d of data) this.bus.emit('k:ticker', d); }
    else if (ch === 'trade') { this.bus.emit('k:trade', { snapshot: m.type === 'snapshot', trades: data }); }
    else if (ch === 'ohlc') { for (const d of data) this.bus.emit('k:ohlc', { symbol: d.symbol, interval: d.interval, bar: { time: Math.floor(Date.parse(d.interval_begin) / 1000), open: d.open, high: d.high, low: d.low, close: d.close, volume: d.volume } }); }
    else if (ch === 'book') { for (const d of data) this.applyBook(d, m.type === 'snapshot'); }
    else if (ch === 'instrument') { this.applyInstruments(data); }
  }
  applyInstruments(data) {
    for (const p of data.pairs || []) {
      if (p.status === 'delisted') { this.pairs.delete(p.symbol); continue; }
      this.pairs.set(p.symbol, { base: p.base, quote: p.quote, dp: p.price_precision, qtyDp: p.qty_precision, status: p.status });
    }
    this.tokensListed = [...this.pairs.keys()].some(isToken);     // if the list came without tokenised shares, don't treat them as missing: ask for them and let Kraken answer
    this.bus.emit('k:instruments', this.pairs);
    this.flush();
  }
  applyBook(d, snapshot) {
    const w = [...this.wanted.values()].find((x) => x.channel === 'book' && x.symbol === d.symbol);
    if (!w) return;
    let b = this.books.get(d.symbol);
    if (snapshot || !b) { b = { bids: new Map(), asks: new Map(), depth: w.arg || CONFIG.bookDepth }; this.books.set(d.symbol, b); }
    for (const side of ['bids', 'asks']) for (const lvl of d[side] || []) { if (lvl.qty === 0) b[side].delete(lvl.price); else b[side].set(lvl.price, lvl.qty); }
    // keep only the best `depth` levels on each side, as Kraken's own book does
    const bids = [...b.bids.entries()].sort((x, y) => y[0] - x[0]).slice(0, b.depth), asks = [...b.asks.entries()].sort((x, y) => x[0] - y[0]).slice(0, b.depth);
    if (b.bids.size > b.depth) b.bids = new Map(bids);
    if (b.asks.size > b.depth) b.asks = new Map(asks);
    this.bus.emit('k:book', { symbol: d.symbol, bids, asks });
  }

  /* ---- history and day statistics, through the local server --------------- */
  async history(symbol, minutes, tokenized) {
    const res = await api('/api/kraken/ohlc?pair=' + encodeURIComponent(symbol) + '&interval=' + minutes + (tokenized ? '&asset_class=tokenized_asset' : ''));
    return res.rows.map((r) => ({ time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[6] }));
  }
  /** Every market's last price and today's opening price (00:00 UTC), for the movers list. */
  async allTickers() { return (await api('/api/kraken/ticker')).tickers; }
}

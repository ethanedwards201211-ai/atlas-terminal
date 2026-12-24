/* ==========================================================================
   A chart panel. The terminal has one big one, and four small ones in the
   grid workspace: each is one of these.

   Two sources:
     Native       candles drawn here from the terminal's own feeds, with volume,
                  two moving averages, the hour's high and low, and an RSI
                  panel underneath that can be switched on
     TradingView  TradingView's own embedded chart, for markets with no candle
                  feed here, or when you want their data and drawing tools

   Drawings (levels, lines, zones, notes) are painted on the Native chart by
   drawings.js. Option-click the chart to drop a level; the assistant draws
   the rest.
   ========================================================================== */
import { CONFIG, TIMEFRAMES, TAGS } from '../config.js';
import { h, fmt, dir, sma, store, autoDp, perFrame } from '../util.js';
import { pal, fade } from '../theme.js';
import { DrawLayer } from './drawings.js';
import { rsi as rsiOf } from '../backtest/engine.js';

const LC = window.LightweightCharts;
const TV_INTERVAL = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1D': 'D', '1W': 'W' };
const two = (n) => String(n).padStart(2, '0');
const RSI_INK = '#c792ff';              // the same purple the assistant uses for its RSI marks
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export class ChartPanel {
  /** opts: key (name its settings are saved under), compact (small grid cell), id, tf */
  constructor(root, market, bus, opts = {}) {
    Object.assign(this, { root, market, bus, key: opts.key || 'main', compact: !!opts.compact });
    const saved = store.get('chart.' + this.key, {});
    this.id = saved.id || opts.id; this.tf = saved.tf || opts.tf || '1h';
    this.src = saved.src || 'native'; this.ma = saved.ma !== false; this.hl = saved.hl !== false; this.rsiOn = saved.rsi === true;
    this.bars = []; this.token = 0; this.lines = []; this.offs = [];
    this.build();
    bus.on('quote', (id) => { if (id === this.id) { this.paintHead(); this.onSpot(); } });
    bus.on('k:ohlc', (e) => this.onKrakenBar(e));
    bus.on('catalogue', () => this.paintHead());
    bus.on('pins', () => this.paintCtl());
    bus.on('theme', () => this.applyTheme(true));
    setInterval(() => { if (!document.hidden) this.drawLevels(); }, 30_000);       // the hour rolls over without a new candle on quiet markets
    this.show(this.id, this.tf);
  }

  /* ---- markup -------------------------------------------------------------- */
  build() {
    const tfBtn = (t) => h('button', { type: 'button', 'data-tf': t.id, onclick: () => this.show(this.id, t.id) }, t.label);
    this.el = {
      tick: h('span', { class: 'c-tick' }), name: h('span', { class: 'c-name' }), tag: h('span', { class: 'tag' }),
      px: h('span', { class: 'c-px num' }), chg: h('span', { class: 'c-chg num' }),
      tfs: h('div', { class: 'seg', role: 'group', 'aria-label': 'Timeframe' }, TIMEFRAMES.map(tfBtn)),
      ma: h('button', { type: 'button', class: 'tog', title: 'Show or hide the 20 and 50 candle moving averages', onclick: () => { this.ma = !this.ma; this.save(); this.drawAverages(); this.paintCtl(); } }, 'MA 20/50'),
      hl: h('button', { type: 'button', class: 'tog', title: 'Mark the high and low of this hour and the hour before', onclick: () => { this.hl = !this.hl; this.save(); this.drawLevels(); this.paintCtl(); } }, 'Hour H/L'),
      rsi: h('button', { type: 'button', class: 'tog', title: 'Show or hide RSI(14) in a panel under the chart, with lines at 70 and 30', onclick: () => { this.rsiOn = !this.rsiOn; this.save(); this.drawRsi(); this.paintCtl(); } }, 'RSI'),
      pin: h('button', { type: 'button', class: 'tog', onclick: () => this.bus.emit('pin', this.id) }, 'Pin'),
      native: h('button', { type: 'button', onclick: () => this.setSource('native') }, 'Native'),
      tv: h('button', { type: 'button', title: 'TradingView\u2019s chart', onclick: () => this.setSource('tv') }, h('span', { class: 'lbl-long' }, 'TradingView'), h('span', { class: 'lbl-short', 'aria-hidden': 'true' }, 'TV')),   // the short label shows in narrow grid tiles
      legend: h('div', { class: 'c-legend num' }), lw: h('div', { class: 'c-lw' }), tvBox: h('div', { class: 'c-tv' }),
      msg: h('div', { class: 'c-msg', role: 'status' }), note: h('div', { class: 'c-note' }),
    };
    const e = this.el;
    this.root.classList.add('chart');
    if (this.compact) this.root.classList.add('compact');
    this.root.replaceChildren(
      h('header', { class: 'c-head' },
        h('div', { class: 'c-id' }, e.tick, e.name, e.tag),
        h('div', { class: 'c-quote' }, e.px, e.chg),
        h('div', { class: 'c-ctl' }, e.tfs, this.compact ? null : e.ma, this.compact ? null : e.hl, this.compact ? null : e.rsi, this.compact ? null : e.pin, h('div', { class: 'seg src', role: 'group', 'aria-label': 'Chart source' }, e.native, e.tv))),
      h('div', { class: 'c-body' }, e.legend, e.lw, e.tvBox, e.msg,
        h('i', { class: 'corner tl' }), h('i', { class: 'corner tr' }), h('i', { class: 'corner bl' }), h('i', { class: 'corner br' })),
      e.note);

    this.chart = LC.createChart(e.lw, {
      autoSize: true,
      layout: { background: { type: 'solid', color: 'transparent' }, fontSize: this.compact ? 10 : 11, attributionLogo: true },
      rightPriceScale: { borderColor: 'rgba(255,255,255,0.10)', scaleMargins: { top: 0.08, bottom: 0.2 }, entireTextOnly: true },
      timeScale: { borderColor: 'rgba(255,255,255,0.10)', timeVisible: true, secondsVisible: false, rightOffset: 6, tickMarkFormatter: (t, type) => this.tick(t, type) },
      crosshair: { mode: LC.CrosshairMode.Normal },
      localization: { timeFormatter: (t) => this.stamp(t) },
    });
    this.candles = this.chart.addSeries(LC.CandlestickSeries, { priceLineColor: 'rgba(255,255,255,0.35)' });
    this.volume = this.chart.addSeries(LC.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
    this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
    const avg = () => this.chart.addSeries(LC.LineSeries, { lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    this.ma20 = avg(); this.ma50 = avg();
    this.marks = LC.createSeriesMarkers(this.candles, []);          // the Backtest workspace draws its trades with these
    this.draw = new DrawLayer(this);                                // levels, lines, zones and notes
    this.applyTheme();
    this.chart.subscribeCrosshairMove((p) => this.paintLegend(p && p.time != null ? p.seriesData.get(this.candles) : null));
    this.levelsSoon = perFrame(() => this.drawLevels());
  }

  /** Take the chart's colours and font from the current theme. Runs at start and whenever the theme changes. */
  applyTheme(changed) {
    const p = pal(), cross = { color: fade(p.accent, 0.45), labelBackgroundColor: fade(p.accent, 0.25) };
    this.chart.applyOptions({ layout: { textColor: p.dim, fontFamily: p.mono }, grid: { vertLines: { color: fade(p.grid, 0.7) }, horzLines: { color: p.grid } }, crosshair: { vertLine: cross, horzLine: cross } });
    this.candles.applyOptions({ upColor: fade(p.up, 0.3), downColor: fade(p.down, 0.62), borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down });
    this.ma20.applyOptions({ color: p.maFast }); this.ma50.applyOptions({ color: p.maSlow });
    if (this.hasVolume) this.volume.setData(this.bars.map((b) => this.volBar(b)));
    if (changed) { this.drawLevels(); if (this.source() === 'tv') this.load(); }       // TradingView's chart takes its background at load time
  }

  /* ---- time on the axis, in this computer's own time zone -------------------- */
  tick(t, type) {
    const d = new Date(t * 1000);
    if (type === 0) return String(d.getFullYear());
    if (type === 1) return MONTHS[d.getMonth()];
    if (type === 2) return d.getDate() + ' ' + MONTHS[d.getMonth()];
    return two(d.getHours()) + ':' + two(d.getMinutes());
  }
  stamp(t) {
    const d = new Date(t * 1000), day = d.getDate() + ' ' + MONTHS[d.getMonth()];
    return this.tfObj().sec >= 86400 ? day + ' ' + d.getFullYear() : DAYS[d.getDay()] + ' ' + day + '  ' + two(d.getHours()) + ':' + two(d.getMinutes());
  }
  tfObj() { return TIMEFRAMES.find((t) => t.id === this.tf) || TIMEFRAMES[3]; }
  save() { store.set('chart.' + this.key, { id: this.id, tf: this.tf, src: this.src, ma: this.ma, hl: this.hl, rsi: this.rsiOn }); }
  /** Show or hide the moving averages (ma), the hour high and low lines (hl) and the RSI panel (rsi). Anything left out stays as it is. */
  overlay({ ma, hl, rsi } = {}) { if (ma != null) this.ma = !!ma; if (hl != null) this.hl = !!hl; if (rsi != null) this.rsiOn = !!rsi; this.save(); this.drawAverages(); this.drawLevels(); this.drawRsi(); this.paintCtl(); }

  /* ---- choosing what to show --------------------------------------------------- */
  show(id, tf) {
    const m = this.market.get(id) || this.market.get(this.id) || this.market.get('X:xau');
    if (!m) return;
    if (this.id !== m.id || !this.watched) { if (this.watched) this.market.unwatch(this.watched); this.market.watch(m.id); this.watched = m.id; }
    this.id = m.id;
    const can = this.market.can(m);
    tf = tf || this.tf;
    if (can.candles && this.src === 'native' && !can.tfs.includes(tf)) {       // nearest timeframe this market's own candles have, preferring the next longer one (TradingView's chart has them all)
      const want = TIMEFRAMES.findIndex((t) => t.id === tf);
      tf = (TIMEFRAMES.slice(want).find((t) => can.tfs.includes(t.id)) || TIMEFRAMES.slice(0, want).reverse().find((t) => can.tfs.includes(t.id)) || {}).id;
    }
    this.tf = tf || this.tf;
    this.save(); this.paintHead(); this.paintCtl();
    this.load();
    this.bus.emit('chart', { key: this.key, id: this.id, tf: this.tf });
  }
  setSource(src) { this.src = src; this.save(); this.paintCtl(); this.load(); }
  /** Native candles when the market has them and Native is chosen; TradingView otherwise. */
  source() { return this.market.can(this.market.get(this.id)).candles && this.src === 'native' ? 'native' : 'tv'; }

  /* ---- loading ------------------------------------------------------------------ */
  async load() {
    const token = ++this.token, m = this.market.get(this.id), tf = this.tfObj();
    this.stopLive();
    const tv = this.source() === 'tv';
    this.root.classList.toggle('is-tv', tv);
    if (tv) { this.drawLevels(); this.drawRsi(); this.draw.sync(); this.bus.emit('bars', { key: this.key, id: this.id, tf: this.tf }); return this.mountTv(m); }       // clears the hour lines, and tells the dial and the backtest there are no native candles
    this.el.tvBox.replaceChildren();
    this.say('Loading candles\u2026');
    try {
      const res = await this.market.history(m.id, tf.id);
      if (token !== this.token) return;
      if (!res.bars.length) throw new Error('The source sent no candles for this timeframe');
      this.setBars(res.bars, m, true);
      this.el.note.textContent = res.note;
      this.say('');
      this.startLive(res.live, m, tf, token);
      this.bus.emit('bars', { key: this.key, id: this.id, tf: this.tf });
    } catch (err) {
      if (token !== this.token) return;
      this.setBars([], m, true);
      this.bus.emit('bars', { key: this.key, id: this.id, tf: this.tf });
      this.el.note.textContent = '';
      this.say('Candles did not load: ' + err.message + '.', [['Try again', () => this.load()], ['Use TradingView', () => this.setSource('tv')]]);
    }
  }
  setBars(bars, m, refit) {
    this.bars = bars;
    const last = bars.length ? bars[bars.length - 1].close : 1, dp = m.dp != null ? m.dp : autoDp(last);
    this.dp = dp;
    this.candles.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: +(10 ** -dp).toFixed(dp) } });
    this.candles.setData(bars);
    this.hasVolume = bars.some((b) => b.volume > 0);
    this.volume.setData(this.hasVolume ? bars.map((b) => this.volBar(b)) : []);
    this.chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: this.hasVolume ? 0.2 : 0.06 } });
    this.drawAverages(); this.drawLevels(); this.drawRsi(); this.draw.sync(); this.paintLegend(null);
    if (refit && bars.length) {
      const show = Math.min(220, Math.max(36, Math.round((this.el.lw.clientWidth - 70) / 6.5)));       // about one candle every 6.5 px, whatever the panel's width
      this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - show) - 0.5, to: bars.length + 5 });
    }
  }
  volBar(b) { const p = pal(); return { time: b.time, value: b.volume, color: b.close >= b.open ? fade(p.up, 0.28) : fade(p.down, 0.34) }; }

  /* ---- keeping the last candle moving -------------------------------------------- */
  startLive(mode, m, tf, token) {
    this.live = mode;
    if (mode === 'ws') { this.market.kraken.want('ohlc', m.sym, tf.kraken); this.offs.push(() => this.market.kraken.drop('ohlc', m.sym, tf.kraken)); }
    if (mode === 'poll') {
      const timer = setInterval(async () => {
        if (document.hidden) return;
        try { const res = await this.market.history(m.id, tf.id); if (token === this.token && res.bars.length) { this.setBars(res.bars, m, false); this.bus.emit('bars', { key: this.key, id: this.id, tf: this.tf }); } } catch (err) { /* keep what is on screen */ }
      }, CONFIG.delayedEveryMs);
      this.offs.push(() => clearInterval(timer));
    }
  }
  stopLive() { for (const off of this.offs) off(); this.offs = []; this.live = null; }
  onKrakenBar(e) {
    const m = this.market.get(this.id);
    if (this.live !== 'ws' || !m || e.symbol !== m.sym || e.interval !== this.tfObj().kraken) return;
    this.push(e.bar);
  }
  /** Gold spot: fold each new 30-second price into the candle that is forming. */
  onSpot() {
    if (this.live !== 'spot' || !this.bars.length) return;
    const q = this.market.quote(this.id);
    if (!q || q.last == null || q.stale) return;
    const time = this.market.bucket(this.tfObj(), Math.floor(Date.now() / 1000)), last = this.bars[this.bars.length - 1];
    if (time === last.time) this.push({ ...last, high: Math.max(last.high, q.last), low: Math.min(last.low, q.last), close: q.last });
    else if (time > last.time) this.push({ time, open: last.close, high: Math.max(last.close, q.last), low: Math.min(last.close, q.last), close: q.last, volume: 0 });
  }
  push(bar) {
    const last = this.bars[this.bars.length - 1];
    if (last && bar.time < last.time) return;
    const fresh = !last || bar.time > last.time;
    if (!fresh) this.bars[this.bars.length - 1] = bar; else this.bars.push(bar);
    this.candles.update(bar);
    if (this.hasVolume) this.volume.update(this.volBar(bar));
    if (this.ma) for (const [series, n] of [[this.ma20, 20], [this.ma50, 50]]) {
      if (this.bars.length < n) continue;
      let sum = 0; for (let i = this.bars.length - n; i < this.bars.length; i++) sum += this.bars[i].close;
      series.update({ time: bar.time, value: sum / n });
    }
    if (this.rsiLine) { const r = rsiOf(this.bars.map((b) => b.close), 14), v = r[r.length - 1]; if (v != null) this.rsiLine.update({ time: bar.time, value: v }); }
    this.levelsSoon();
    if (!this.hovering) this.paintLegend(null);
    if (fresh) this.bus.emit('bars', { key: this.key, id: this.id, tf: this.tf });      // a candle has just finished
  }

  /* ---- overlays ---------------------------------------------------------------------- */
  drawAverages() {
    const on = this.ma && !this.compact;
    this.ma20.setData(on ? sma(this.bars, 20) : []); this.ma50.setData(on ? sma(this.bars, 50) : []);
  }
  /**
   * RSI(14) in its own panel under the candles, on a fixed 0 to 100 scale with dashed lines at 70 and 30.
   * Only on the big Native chart: the panel is added when it is switched on and taken away again when it is not.
   */
  drawRsi() {
    const on = this.rsiOn && !this.compact && this.source() === 'native' && this.bars.length > 15;
    if (!on) { if (this.rsiLine) { this.chart.removeSeries(this.rsiLine); this.rsiLine = null; } return; }
    if (!this.rsiLine) {
      this.rsiLine = this.chart.addSeries(LC.LineSeries, { color: RSI_INK, lineWidth: 2, title: 'RSI 14', priceLineVisible: false, crosshairMarkerVisible: false, priceFormat: { type: 'price', precision: 0, minMove: 1 }, autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) }, 1);
      this.rsiLine.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
      for (const level of [70, 30]) this.rsiLine.createPriceLine({ price: level, color: 'rgba(255,255,255,0.32)', lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: '' });
      const pane = this.chart.panes()[1];
      if (pane) pane.setHeight(Math.max(64, Math.round(this.el.lw.clientHeight * 0.24)));
    }
    const r = rsiOf(this.bars.map((b) => b.close), 14);
    this.rsiLine.setData(this.bars.map((b, i) => (r[i] == null ? null : { time: b.time, value: r[i] })).filter(Boolean));
  }
  /** The hour's high and low (solid) and the previous hour's (dotted). Blue marks highs, red marks lows. */
  drawLevels() {
    for (const line of this.lines) this.candles.removePriceLine(line);
    this.lines = [];
    const report = (range, why) => this.bus.emit('hour', { key: this.key, id: this.id, range, why });       // the Key figures dial listens for this
    if (this.source() !== 'native') return report(null, 'on the native chart only');
    if (!this.bars.length) return report(null, 'waiting for candles');
    const add = (price, color, style, title, label, text) => this.lines.push(this.candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title, axisLabelColor: label || color, axisLabelTextColor: text || '#00121a' }));
    const m = this.market.get(this.id), q = this.market.quote(this.id);
    if (m.spot && !m.spotCandles && q && q.last != null) add(q.last, 'rgba(255,255,255,0.7)', LC.LineStyle.SparseDotted, 'spot', '#e8ecf2', '#000');
    const tf = this.tfObj();
    if (tf.sec > 3600) return report(null, 'on 1h charts or shorter');
    const hour = Math.floor(Date.now() / 3600000) * 3600, span = (from, to) => {
      let hi = -Infinity, lo = Infinity;
      for (let i = this.bars.length - 1; i >= 0 && this.bars[i].time >= from; i--) { const b = this.bars[i]; if (b.time < to) { hi = Math.max(hi, b.high); lo = Math.min(lo, b.low); } }
      return hi > -Infinity ? [hi, lo] : null;
    };
    const now = span(hour, hour + 3600), prev = span(hour - 3600, hour);
    report(now, 'no candle yet this hour');
    if (!this.hl) return;
    if (prev && !this.compact) { add(prev[0], 'rgba(0,191,255,0.55)', LC.LineStyle.Dotted, '', '#0b3a52', '#a6e4ff'); add(prev[1], 'rgba(255,23,68,0.6)', LC.LineStyle.Dotted, '', '#4d0f1d', '#ffb8c4'); }
    if (now) { add(now[0], CONFIG.highColor, LC.LineStyle.Solid, this.compact ? 'H' : 'hour high', CONFIG.highColor, '#00121a'); add(now[1], CONFIG.lowColor, LC.LineStyle.Solid, this.compact ? 'L' : 'hour low', CONFIG.lowColor, '#fff'); }
  }

  /** Marks on candles: [{ time, position, color, shape }], oldest first. An empty list clears them. */
  setMarkers(list) { this.marks.setMarkers(list); }
  /** Move the view so the stretch between two times sits in the middle with room either side. */
  lookAt(from, to) {
    const sec = this.tfObj().sec, pad = Math.max(30 * sec, (to - from) * 1.5);
    try { this.chart.timeScale().setVisibleRange({ from: from - pad, to: to + pad }); } catch (e) { /* the range is outside the loaded candles */ }
    this.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /* ---- TradingView --------------------------------------------------------------------- */
  mountTv(m) {
    this.say('');
    this.el.note.textContent = 'Chart by TradingView, using its own data. Its prices can differ from the numbers in this terminal.';
    const config = { autosize: true, symbol: m.tv, interval: TV_INTERVAL[this.tf] || '60', timezone: CONFIG.tvTimezone, theme: 'dark', style: '1', locale: 'en', backgroundColor: fade(pal().panel, 1), gridColor: 'rgba(255,255,255,0.05)', allow_symbol_change: false, hide_side_toolbar: this.compact, hide_top_toolbar: this.compact, withdateranges: !this.compact, save_image: false, calendar: false, support_host: 'https://www.tradingview.com' };
    const script = h('script', { src: 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js', async: true });
    script.textContent = JSON.stringify(config);
    const token = this.token, failed = () => { if (token === this.token && !this.el.tvBox.querySelector('iframe')) this.say('TradingView\u2019s chart did not load. Check the internet connection.', this.market.can(m).candles ? [['Use native candles', () => this.setSource('native')]] : [['Try again', () => this.load()]]); };
    script.onerror = failed; setTimeout(failed, 9000);
    this.el.tvBox.replaceChildren(h('div', { class: 'tradingview-widget-container' },
      h('div', { class: 'tradingview-widget-container__widget' }),
      h('div', { class: 'tradingview-widget-copyright' }, h('a', { href: 'https://www.tradingview.com/', rel: 'noopener nofollow', target: '_blank' }, 'Track all markets on TradingView')),
      script));
  }

  /* ---- painting the header -------------------------------------------------------------- */
  say(text, actions) {
    this.el.msg.replaceChildren(text ? h('p', {}, text) : '', actions ? h('div', { class: 'acts' }, actions.map(([label, fn]) => h('button', { type: 'button', class: 'btn', onclick: fn }, label))) : '');
    this.el.msg.hidden = !text;
  }
  paintHead() {
    const m = this.market.get(this.id); if (!m) return;
    const q = this.market.quote(m.id), e = this.el, tag = this.market.tag(m, q);
    e.tick.textContent = m.ticker; e.name.textContent = m.name;
    e.tag.textContent = tag; e.tag.dataset.t = tag; e.tag.title = TAGS[tag] || '';
    e.px.textContent = q && q.last != null ? fmt.price(q.last, m.dp) : '\u2014';
    const d = q ? dir(q.pct) : 'flat';
    e.chg.className = 'c-chg num ' + d;
    e.chg.textContent = !q || q.pct == null ? (m.feed === 'tv' ? 'chart only' : '') : (q.chg != null ? fmt.signed(q.chg, m.dp) + '  ' : '') + fmt.pct(q.pct);
    if (q && q.last != null && this.lines.length && m.spot && !m.spotCandles) this.levelsSoon();
  }
  paintCtl() {
    const m = this.market.get(this.id), can = this.market.can(m), src = this.source(), e = this.el;
    for (const b of e.tfs.children) { b.classList.toggle('on', b.dataset.tf === this.tf); b.disabled = src === 'native' && !can.tfs.includes(b.dataset.tf); b.title = b.disabled ? 'This market has no ' + b.dataset.tf + ' candles here. TradingView has them.' : ''; }
    e.ma.classList.toggle('on', this.ma); e.hl.classList.toggle('on', this.hl); e.rsi.classList.toggle('on', this.rsiOn);
    e.ma.setAttribute('aria-pressed', this.ma); e.hl.setAttribute('aria-pressed', this.hl); e.rsi.setAttribute('aria-pressed', this.rsiOn);
    e.ma.disabled = e.hl.disabled = e.rsi.disabled = src !== 'native';
    const pinned = store.get('pins', []).includes(this.id);
    e.pin.classList.toggle('on', pinned); e.pin.setAttribute('aria-pressed', pinned); e.pin.textContent = pinned ? 'Pinned' : 'Pin'; e.pin.title = pinned ? 'Take this market out of the Pinned group' : 'Keep this market at the top of the Markets panel';
    e.native.classList.toggle('on', src === 'native'); e.tv.classList.toggle('on', src === 'tv');
    e.native.disabled = !can.candles; e.native.title = can.candles ? '' : 'There is no free candle feed for this market, so it uses TradingView\u2019s chart.';
  }
  paintLegend(bar) {
    this.hovering = !!bar;
    const b = bar || this.bars[this.bars.length - 1], e = this.el.legend;
    if (!b || this.source() !== 'native') { e.textContent = ''; return; }
    const d = dir(b.close - b.open), p = (v) => fmt.price(v, this.dp), cell = (k, v) => [h('span', { class: 'k' }, k), h('span', { class: d }, v)];
    const full = this.bars.find((x) => x.time === b.time) || b;
    e.replaceChildren(...cell('O', p(b.open)), ...cell('H', p(b.high)), ...cell('L', p(b.low)), ...cell('C', p(b.close)),
      ...(this.hasVolume && !this.compact ? cell('Vol', fmt.compact(full.volume)) : []),
      ...(this.compact ? [] : cell('', fmt.pct((b.close - b.open) / b.open * 100))));
  }
}

/* ==========================================================================
   The Backtest workspace: pick a set of rules, and see what they would have
   done on the candles that are on the main chart. The arithmetic lives in
   js/backtest/engine.js; this file is only the screen around it.

   It always tests exactly what the chart shows (same market, same timeframe,
   finished candles only), marks each trade on the chart, and plots the stake
   against simply buying and holding.
   ========================================================================== */
import { STRATEGIES, strategy, defaults, run, nearby } from '../backtest/engine.js';
import { h, fmt, dir, store, clamp } from '../util.js';
import { pal, fade } from '../theme.js';

const LC = window.LightweightCharts;
const SIDES = [['both', 'Both ways'], ['long', 'Buy only'], ['short', 'Short only']];
const WHY = { target: 'target', stop: 'stop', time: 'time up', signal: 'rule', end: 'still open' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pct = (v, dp = 2) => (v == null || !isFinite(v) ? '\u2014' : fmt.pct(v, dp));

export class Backtest {
  constructor(panel, curveRoot, market, bus, chart) {
    Object.assign(this, { panel, curveRoot, market, bus, chart, on: false });
    const saved = store.get('bt', {});
    this.strat = strategy(saved.strat || 'hour');
    this.params = saved.params || {};                                    // settings per rule set, so switching back keeps them
    this.side = saved.side || 'both';
    this.cost = saved.cost == null ? 0.05 : saved.cost;
    this.slip = saved.slip == null ? 0.01 : saved.slip;
    this.build();
    bus.on('bars', (e) => { if (e.key === chart.key) this.soon(); });
    bus.on('theme', () => { this.paintCurveTheme(); if (this.on) this.soon(); });
    bus.on('quote', (id) => { if (this.on && id === chart.id) this.hint(); });
  }

  /* ---- markup --------------------------------------------------------------------- */
  build() {
    this.sub = h('span', { class: 'p-sub' });
    this.pick = h('select', { 'aria-label': 'Rules', onchange: () => { this.strat = strategy(this.pick.value); this.drawParams(); this.changed(); } }, STRATEGIES.map((s) => h('option', { value: s.id, selected: s.id === this.strat.id }, s.name)));
    this.blurb = h('p', { class: 'bt-blurb' });
    this.fields = h('div', { class: 'bt-fields' });
    this.sideSel = h('select', { onchange: () => { this.side = this.sideSel.value; this.changed(); } }, SIDES.map(([v, label]) => h('option', { value: v, selected: v === this.side }, label)));
    this.costIn = h('input', { type: 'number', min: '0', max: '2', step: '0.01', value: String(this.cost), inputmode: 'decimal', oninput: () => { const v = parseFloat(this.costIn.value); this.cost = isFinite(v) ? clamp(v, 0, 2) : 0; this.changed(); } });
    this.slipIn = h('input', { type: 'number', min: '0', max: '1', step: '0.01', value: String(this.slip), inputmode: 'decimal', title: 'How much worse than its level a stop or breakout order fills. Targets are not affected.', oninput: () => { const v = parseFloat(this.slipIn.value); this.slip = isFinite(v) ? clamp(v, 0, 1) : 0; this.changed(); } });
    this.costHint = h('span', { class: 'bt-hint' });
    this.msg = h('div', { class: 'bt-msg', role: 'status' });
    this.head = h('div', { class: 'bt-head' });
    this.figs = h('dl', { class: 'figs' });
    this.notes = h('div', { class: 'bt-notes' });
    this.near = h('div', { class: 'bt-near' });
    this.list = h('div', { class: 'bt-trades' });
    this.out = h('div', { class: 'bt-out' }, this.head, this.notes, this.figs, this.near,
      h('header', { class: 'p-head' }, h('h2', {}, 'Trades'), this.tradeSub = h('span', { class: 'p-sub' })),
      h('div', { class: 'cols bt-cols' }, h('span', {}, 'In'), h('span', {}, 'Side'), h('span', {}, 'Entry'), h('span', {}, 'Exit'), h('span', {}, 'Out'), h('span', {}, 'Result')), this.list,
      h('p', { class: 'foot' }, 'A test on past prices, with these assumptions: orders decided on one candle are filled on the next; a candle that touches both stop and target counts as the stop; stops and breakouts fill worse than their level by the slippage setting; nothing else is known about what happened inside a candle. It ignores financing and whether your size could be filled. Past results do not predict future ones, and none of this is advice.'));
    this.panel.replaceChildren(
      h('header', { class: 'p-head' }, h('h2', {}, 'Backtest'), this.sub),
      h('div', { class: 'bt-form' },
        h('label', { class: 'field wide' }, h('span', {}, 'Rules'), this.pick), this.blurb, this.fields,
        h('label', { class: 'field' }, h('span', {}, 'Direction'), this.sideSel),
        h('label', { class: 'field' }, h('span', {}, 'Cost per side, %'), this.costIn),
        h('label', { class: 'field' }, h('span', {}, 'Slippage on stops, %'), this.slipIn), this.costHint),
      this.msg, this.out);

    // the stake curve under the chart
    this.legend = h('span', { class: 'bt-legend' });
    this.plot = h('div', { class: 'bt-plot' });
    this.curveRoot.replaceChildren(h('header', { class: 'p-head' }, h('h2', {}, 'Stake over time'), this.legend), this.plot);
    this.curve = LC.createChart(this.plot, {
      autoSize: true, layout: { background: { type: 'solid', color: 'transparent' }, fontSize: 10, attributionLogo: false },
      rightPriceScale: { borderColor: 'rgba(255,255,255,0.10)', scaleMargins: { top: 0.12, bottom: 0.12 }, entireTextOnly: true },
      timeScale: { borderColor: 'rgba(255,255,255,0.10)', timeVisible: true, secondsVisible: false, tickMarkFormatter: (t, type) => this.chart.tick(t, type) },
      crosshair: { mode: LC.CrosshairMode.Normal }, localization: { timeFormatter: (t) => this.chart.stamp(t) }, handleScroll: false, handleScale: false,
    });
    const fmtPct = { type: 'custom', minMove: 0.01, formatter: (v) => fmt.pct(v, Math.abs(v) >= 100 ? 0 : 1) };
    this.holdLine = this.curve.addSeries(LC.LineSeries, { lineWidth: 1, priceFormat: fmtPct, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
    this.stakeLine = this.curve.addSeries(LC.LineSeries, { lineWidth: 2, priceFormat: fmtPct, priceLineVisible: false, lastValueVisible: true });
    this.zero = this.stakeLine.createPriceLine({ price: 0, color: 'rgba(255,255,255,0.3)', lineWidth: 1, lineStyle: LC.LineStyle.Dotted, axisLabelVisible: false, title: '' });
    this.paintCurveTheme();
    this.drawParams();
    new ResizeObserver(() => this.curve.timeScale().fitContent()).observe(this.plot);       // the panel is hidden until the workspace opens: fit again once it has a size
  }
  paintCurveTheme() {
    const p = pal();
    this.curve.applyOptions({ layout: { textColor: p.dim, fontFamily: p.mono }, grid: { vertLines: { color: fade(p.grid, 0.7) }, horzLines: { color: p.grid } } });
    this.stakeLine.applyOptions({ color: p.accent }); this.holdLine.applyOptions({ color: p.dim });
    this.legend.replaceChildren(h('i', { style: 'background:' + p.accent }), 'these rules', h('i', { style: 'background:' + p.dim }), 'buy and hold');
  }
  drawParams() {
    const s = this.strat, p = this.values();
    this.blurb.textContent = s.blurb;
    this.fields.replaceChildren(...s.params.map((d) => h('label', { class: 'field' }, h('span', {}, d.label),
      h('input', { type: 'number', min: String(d.min), max: String(d.max), step: String(d.step), value: String(p[d.key]), inputmode: 'decimal', oninput: (e) => {
        const v = parseFloat(e.target.value); if (!isFinite(v)) return;
        this.params[s.id] = { ...this.values(), [d.key]: clamp(v, d.min, d.max) }; this.changed();
      } }))));
  }
  values() { return { ...defaults(this.strat), ...(this.params[this.strat.id] || {}) }; }
  changed() { store.set('bt', { strat: this.strat.id, params: this.params, side: this.side, cost: this.cost, slip: this.slip }); this.soon(); }
  soon() { if (!this.on) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 120); }

  /** Called when the Backtest workspace is opened or left. */
  setActive(on) {
    this.on = on;
    if (on) this.run(); else { clearTimeout(this.timer); this.chart.setMarkers([]); }
  }

  /** Half the live gap between buyers and sellers, as a guide to a realistic cost. */
  hint() {
    const q = this.market.quote(this.chart.id);
    this.costHint.textContent = q && q.spread != null ? 'Half the live spread on this market is ' + (q.spread / 2).toFixed(3) + '% right now. Add your broker\u2019s fee on top.' : 'Use your broker\u2019s fee plus half its usual spread.';
  }

  /* ---- run and show ------------------------------------------------------------------ */
  stop(text, actions) {
    this.msg.replaceChildren(h('p', {}, text), actions ? h('div', { class: 'acts' }, actions.map(([label, fn]) => h('button', { type: 'button', class: 'btn', onclick: fn }, label))) : '');
    this.msg.hidden = false; this.out.hidden = true;
    this.chart.setMarkers([]); this.stakeLine.setData([]); this.holdLine.setData([]);
    return { error: text };
  }
  /** For the assistant: choose a rule set (or keep the current one), run it on the chart as it stands, and hand back the result or { error }. */
  test(id) {
    if (id && id !== this.strat.id) { this.strat = strategy(id); this.pick.value = this.strat.id; this.drawParams(); store.set('bt', { strat: this.strat.id, params: this.params, side: this.side, cost: this.cost, slip: this.slip }); }
    clearTimeout(this.timer);
    this.on = true;
    return this.run() || { error: 'The test could not run.' };
  }
  /** Runs the test and shows it. Returns { error } when there is nothing to test, otherwise the result with what it was run on. */
  run() {
    if (!this.on) return;
    const c = this.chart, m = this.market.get(c.id), tf = c.tfObj(), s = this.strat, p = this.values();
    if (!m) return { error: 'No market is selected.' };
    this.sub.textContent = m.ticker + ', ' + tf.label + ' candles';
    this.hint();
    if (!this.market.can(m).candles) return this.stop(m.name + ' has no candles of its own here, so there is nothing to test. Pick a market with native candles: gold, crypto, EUR/USD, GBP/USD, an index or a share.');
    if (c.source() !== 'native') return this.stop('The chart is showing TradingView, whose candles this page cannot read. Switch to the terminal\u2019s own candles to test.', [['Use native candles', () => c.setSource('native')]]);
    const need = s.needs(tf.sec);
    if (need) return this.stop(need, this.market.can(m).tfs.includes('15m') ? [['Use 15m candles', () => c.show(c.id, '15m')], ['Use 5m candles', () => c.show(c.id, '5m')]] : null);
    const bad = s.check ? s.check(p) : '';
    if (bad) return this.stop(bad);
    const now = Date.now() / 1000, bars = c.bars.filter((b) => b.time + tf.sec <= now);          // finished candles only
    if (bars.length < 60) return this.stop(c.bars.length ? 'Only ' + bars.length + ' finished candles are loaded for this market and timeframe. That is too few to test anything.' : 'Waiting for candles\u2026');
    const opts = { costPct: this.cost, slipPct: this.slip, side: this.side, sec: tf.sec };
    const res = run(bars, s, p, opts);
    this.msg.hidden = true; this.out.hidden = false;
    this.show(res, bars, m, tf, nearby(bars, s, p, opts));
    return { stats: res.stats, rules: s.name, rulesId: s.id, market: m.ticker, timeframe: tf.id, side: this.side, cost: this.cost, slip: this.slip };
  }

  show(res, bars, m, tf, table) {
    const st = res.stats, P = pal(), daily = tf.sec >= 86400;
    const two = (n) => String(n).padStart(2, '0');
    const when = (t) => { const d = new Date(t * 1000), day = d.getDate() + ' ' + MONTHS[d.getMonth()]; return daily ? day + ' ' + d.getFullYear() : day + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()); };
    const span = (st.to - st.from) / 86400;

    // headline
    this.head.replaceChildren(
      h('div', { class: 'bt-big' }, h('span', { class: 'k' }, 'These rules'), h('span', { class: 'num v ' + dir(st.net) }, pct(st.net))),
      h('div', { class: 'bt-big' }, h('span', { class: 'k' }, 'Buy and hold'), h('span', { class: 'num v ' + dir(st.hold) }, pct(st.hold))),
      h('p', { class: 'bt-span' }, st.candles + ' candles, ' + when(st.from) + ' to ' + when(st.to) + ' (' + (span >= 2 ? Math.round(span) + ' days' : Math.round(span * 24) + ' hours') + ').'));

    // cautions, most serious first
    const notes = [];
    if (st.trades === 0) notes.push('These rules made no trades on these candles.');
    else if (st.trades < 30) notes.push('Only ' + st.trades + ' trade' + (st.trades === 1 ? '' : 's') + '. That is far too few to tell a rule that works from luck.');
    if (span < 7 && !daily) notes.push('This covers only ' + (span >= 2 ? Math.round(span) + ' days' : Math.round(span * 24) + ' hours') + ' of prices. One quiet or wild stretch can decide the whole result.');
    if (m.spotCandles && tf.sec < 86400) notes.push('Gold spot candles here are built from 5-minute samples, so highs and lows are understated and breakouts and stops can be missed. The GOLDC row has full candles.');
    if (m.tokenized) notes.push('These are token prices on Kraken, which can differ from the share\u2019s own market.');
    if (this.cost === 0) notes.push('Costs are set to zero, which flatters every result.');
    if (this.slip === 0 && res.trades.some((t) => t.stop != null)) notes.push('Slippage is set to zero, so every stop and breakout fills exactly at its level. Real fills are worse, which flatters breakout rules.');
    this.notes.replaceChildren(...notes.map((t) => h('p', {}, t)));

    // figures
    const rows = [], add = (k, v, cls) => rows.push(h('div', { class: 'fig' }, h('dt', {}, k), h('dd', { class: 'num ' + (cls || '') }, v)));
    add('Trades', st.trades + (st.trades ? '  (' + st.longs + ' buys, ' + st.shorts + ' shorts)' : ''));
    add('Winning trades', st.winRate == null ? '\u2014' : st.wins + ' of ' + st.trades + '  (' + st.winRate.toFixed(0) + '%)');
    add('Wins \u00f7 losses, in money', st.profitFactor == null ? (st.trades ? 'no losing trades' : '\u2014') : st.profitFactor.toFixed(2));
    add('Average trade', pct(st.avg, 3), dir(st.avg));
    add('Average win / loss', pct(st.avgWin, 3) + '  /  ' + pct(st.avgLoss, 3));
    add('Best / worst trade', pct(st.best) + '  /  ' + pct(st.worst));
    add('Deepest fall from a peak', '\u2212' + st.drawdown.toFixed(2) + '%  (hold: \u2212' + st.holdDrawdown.toFixed(2) + '%)');
    add('Time in a trade', st.exposure == null ? '\u2014' : st.exposure.toFixed(0) + '% of candles');
    add('First half / second half', pct(st.firstHalf) + '  /  ' + pct(st.secondHalf));
    this.figs.replaceChildren(...rows);

    // nearby settings
    if (table) {
      const cell = (c) => (c ? h('td', { class: 'num ' + dir(c.net) + (c.here ? ' here' : ''), title: c.trades + ' trades' }, pct(c.net, 1)) : h('td', { class: 'num dim' }, 'n/a'));
      this.near.replaceChildren(
        h('header', { class: 'p-head' }, h('h2', {}, 'Nearby settings')),
        h('p', { class: 'bt-hint' }, 'The same test with the two main settings one step either side. The outlined cell is yours. If the neighbours disagree wildly, the headline number owes more to luck than to the rule.'),
        h('table', { class: 'near' },
          h('thead', {}, h('tr', {}, h('td', {}, table.rowKey.label.split(',')[0] + ' \u2193   ' + table.colKey.label.split(',')[0] + ' \u2192'), table.cols.map((v) => h('th', { scope: 'col', class: 'num' }, String(v))))),
          h('tbody', {}, table.rows.map((rv, i) => h('tr', {}, h('th', { scope: 'row', class: 'num' }, String(rv)), table.cells[i].map(cell))))));
    } else this.near.replaceChildren();

    // trades, newest first
    this.tradeSub.textContent = res.trades.length ? 'newest first, click one to see it on the chart' : '';
    const dp = m.dp;
    this.list.replaceChildren(...(res.trades.length ? res.trades.slice().reverse().slice(0, 400).map((t) => h('button', { type: 'button', class: 'bt-trade', onclick: () => this.chart.lookAt(t.entryTime, t.exitTime) },
      h('span', { class: 'num dim' }, when(t.entryTime)), h('span', { class: t.dir > 0 ? 'up' : 'down' }, t.dir > 0 ? 'buy' : 'short'),
      h('span', { class: 'num' }, fmt.price(t.entry, dp)), h('span', { class: 'num' }, fmt.price(t.exit, dp)), h('span', { class: 'dim' }, WHY[t.reason] || t.reason), h('span', { class: 'num ' + dir(t.ret) }, pct(t.ret * 100, 2)))) : [h('p', { class: 'empty' }, 'No trades to list.')]));

    // marks on the chart: an arrow where each trade went in, a dot where it came out
    const marks = [];
    for (const t of res.trades.slice(-400)) {
      marks.push({ time: t.entryTime, position: t.dir > 0 ? 'belowBar' : 'aboveBar', color: t.dir > 0 ? P.up : P.down, shape: t.dir > 0 ? 'arrowUp' : 'arrowDown' });
      marks.push({ time: t.exitTime, position: t.dir > 0 ? 'aboveBar' : 'belowBar', color: t.ret > 0 ? P.up : P.down, shape: 'circle', size: 0.6 });
    }
    this.chart.setMarkers(marks.sort((a, b) => a.time - b.time));

    // the stake curve
    this.stakeLine.setData(res.curve.map((x) => ({ time: x.time, value: (x.value - 1) * 100 })));
    this.holdLine.setData(res.hold.map((x) => ({ time: x.time, value: (x.value - 1) * 100 })));
    this.curve.timeScale().fitContent();
    this.last = res;
  }
}

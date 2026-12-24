/* ==========================================================================
   Backtest engine: replays a set of rules over past candles and records the
   trades they would have made. Pure arithmetic: no page, no network, so it
   can be checked on its own (see tests/engine.test.mjs).

   The rules it plays by, chosen so results err on the cautious side:

   1. No peeking. A rule only sees candles that have already closed. What it
      decides on one candle is acted on in the next.
   2. Market orders fill at the next candle's open.
   3. Breakout orders fill at their level, or at the open if the candle opens
      beyond it (a gap), which is a worse price. Real stop orders rarely fill
      exactly at their level: the slippage setting moves breakout fills and
      stop exits against you by that much (never beyond the candle's range).
      Tested on random prices, leaving it at zero flatters breakout rules by
      about half of one price jump per fill.
   4. If one candle touches both the stop and the target, the stop is taken
      to have been hit first.
   5. On the candle where a breakout order fills, a touch of the stop counts
      as a loss, even though the low may have come before the entry.
   6. If the high and the low breakout levels are both touched in one candle,
      the one nearer the open is taken first.
   7. Costs are charged on the way in and on the way out.
   8. A trade still open at the end is closed at the last close.

   What it cannot know: what happened inside a candle beyond its open, high,
   low and close; slippage; overnight financing; whether size was available.

   To add a rule set: add an object to STRATEGIES with prepare() and next().
   ========================================================================== */

/* ---- indicators: each returns one value per candle, null until there is enough history ---- */
export function sma(values, n) {
  const out = new Array(values.length).fill(null); let sum = 0;
  for (let i = 0; i < values.length; i++) { sum += values[i]; if (i >= n) sum -= values[i - n]; if (i >= n - 1) out[i] = sum / n; }
  return out;
}
/** Relative strength index, Wilder's smoothing. */
export function rsi(closes, n) {
  const out = new Array(closes.length).fill(null); let up = 0, down = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) { up += g / n; down += l / n; } else { up = (up * (n - 1) + g) / n; down = (down * (n - 1) + l) / n; }
    if (i >= n) out[i] = down === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / down);
  }
  return out;
}
/** Highest high / lowest low of the n candles before candle i (not including it). */
function before(bars, n, pick, best) {
  const out = new Array(bars.length).fill(null);
  for (let i = n; i < bars.length; i++) { let v = pick(bars[i - 1]); for (let k = 2; k <= n; k++) v = best(v, pick(bars[i - k])); out[i] = v; }
  return out;
}
const hourOf = (t) => Math.floor(t / 3600);

/* ---- rule sets -----------------------------------------------------------------------------
   prepare(bars, p, env)   work out indicators once. env.sec is the candle length in seconds.
   next(i, c, pos, bars)   called after candle i closes. May return:
       { long: order, short: order }   orders for the following candles
       { exit: true }                  close the open trade at the next open
       { cancel: true }                drop orders that are waiting
     order = { type: 'market' } or { type: 'stop', price }, with optional stop and target prices.
     untilTime (seconds): waiting orders lapse at this time. exitTime: an open trade is closed by then.
   Text is written for someone who has not met the rule before.
   -------------------------------------------------------------------------------------------- */
export const STRATEGIES = [
  {
    id: 'hour', name: 'Hour breakout',
    blurb: 'Takes the high and low of each finished hour. In the next hour it buys if price breaks above that high, or sells short if it breaks below that low. The stop sits back inside the range, the target is a multiple of the stop distance, and anything still open when time runs out is closed.',
    needs: (sec) => (sec < 3600 ? '' : 'Hour breakout needs candles shorter than an hour. Switch the chart to 1m, 5m or 15m.'),
    params: [
      { key: 'rr', label: 'Target, \u00d7 the stop distance', def: 1.5, min: 0.5, max: 5, step: 0.5, sweep: true },
      { key: 'stop', label: 'Stop, % of the hour\u2019s range', def: 100, min: 25, max: 100, step: 25, sweep: true },
      { key: 'hold', label: 'Close after, hours', def: 1, min: 1, max: 8, step: 1 },
      { key: 'from', label: 'Trade from, hour of day', def: 0, min: 0, max: 23, step: 1 },
      { key: 'to', label: 'Trade until, hour of day', def: 24, min: 1, max: 24, step: 1 },
    ],
    prepare(bars) {
      // mark the last candle of every hour that has the candle after it, with that hour's high and low
      const last = new Array(bars.length).fill(false), hi = [], lo = [];
      let h = -Infinity, l = Infinity, start = 0;
      for (let i = 0; i < bars.length; i++) {
        if (i && hourOf(bars[i].time) !== hourOf(bars[i - 1].time)) { h = -Infinity; l = Infinity; start = i; }
        h = Math.max(h, bars[i].high); l = Math.min(l, bars[i].low);
        hi[i] = h; lo[i] = l;
        last[i] = i < bars.length - 1 && hourOf(bars[i + 1].time) !== hourOf(bars[i].time) && i > start;      // at least two candles, so one print is not a "range"
      }
      return { last, hi, lo };
    },
    next(i, c, pos, bars, p) {
      if (!c.last[i]) return null;
      const hour = hourOf(bars[i].time), range = c.hi[i] - c.lo[i], clock = new Date((hour + 1) * 3600000).getHours();
      const open = p.from < p.to ? clock >= p.from && clock < p.to : clock >= p.from || clock < p.to;      // a window that runs past midnight
      if (!(range > 0) || !open) return { cancel: true };
      const risk = range * p.stop / 100;
      return {
        long: { type: 'stop', price: c.hi[i], stop: c.hi[i] - risk, target: c.hi[i] + p.rr * risk },
        short: { type: 'stop', price: c.lo[i], stop: c.lo[i] + risk, target: c.lo[i] - p.rr * risk },
        untilTime: (hour + 2) * 3600, exitTime: (hour + 1 + p.hold) * 3600,
      };
    },
  },
  {
    id: 'cross', name: 'Average cross',
    blurb: 'Buys when the fast moving average crosses above the slow one, and sells short when it crosses back below. Always in the market once the first cross has happened; there is no stop.',
    needs: () => '',
    check: (p) => (p.fast < p.slow ? '' : 'The fast average has to be shorter than the slow one.'),
    params: [
      { key: 'fast', label: 'Fast average, candles', def: 20, min: 5, max: 100, step: 5, sweep: true },
      { key: 'slow', label: 'Slow average, candles', def: 50, min: 20, max: 300, step: 10, sweep: true },
    ],
    prepare(bars, p) { const c = bars.map((b) => b.close); return { fast: sma(c, p.fast), slow: sma(c, p.slow) }; },
    next(i, c, pos) {
      if (i < 1 || c.slow[i - 1] == null) return null;
      const was = c.fast[i - 1] - c.slow[i - 1], now = c.fast[i] - c.slow[i];
      if (was <= 0 && now > 0) return { exit: !!pos && pos.dir < 0, long: { type: 'market' } };
      if (was >= 0 && now < 0) return { exit: !!pos && pos.dir > 0, short: { type: 'market' } };
      return null;
    },
  },
  {
    id: 'channel', name: 'Channel breakout',
    blurb: 'Buys when a candle closes above the highest high of the last N candles, and sells short when one closes below their lowest low. Gets out when price closes back through the shorter exit channel.',
    needs: () => '',
    params: [
      { key: 'entry', label: 'Entry channel, candles', def: 20, min: 5, max: 100, step: 5, sweep: true },
      { key: 'exit', label: 'Exit channel, candles', def: 10, min: 5, max: 50, step: 5, sweep: true },
    ],
    prepare(bars, p) {
      const H = (b) => b.high, L = (b) => b.low;
      return { top: before(bars, p.entry, H, Math.max), bottom: before(bars, p.entry, L, Math.min), exitTop: before(bars, p.exit, H, Math.max), exitBottom: before(bars, p.exit, L, Math.min) };
    },
    next(i, c, pos, bars) {
      if (c.top[i] == null || c.exitTop[i] == null) return null;
      const close = bars[i].close, up = close > c.top[i], down = close < c.bottom[i];
      if (!pos) return up ? { long: { type: 'market' } } : down ? { short: { type: 'market' } } : null;
      if (pos.dir > 0 && close < c.exitBottom[i]) return { exit: true, short: down ? { type: 'market' } : null };
      if (pos.dir < 0 && close > c.exitTop[i]) return { exit: true, long: up ? { type: 'market' } : null };
      return null;
    },
  },
  {
    id: 'rsi', name: 'RSI swing',
    blurb: 'A bet on stretched moves snapping back. Buys when the relative strength index drops below the level, sells short when it rises above 100 minus the level, and gets out when it returns to 50 or the trade has run too long. There is no stop.',
    needs: () => '',
    params: [
      { key: 'len', label: 'RSI length, candles', def: 14, min: 4, max: 30, step: 2, sweep: true },
      { key: 'level', label: 'Buy below (sell above 100 minus this)', def: 30, min: 10, max: 45, step: 5, sweep: true },
      { key: 'max', label: 'Give up after, candles', def: 40, min: 5, max: 200, step: 5 },
    ],
    prepare(bars, p) { return { r: rsi(bars.map((b) => b.close), p.len) }; },
    next(i, c, pos, bars, p) {
      if (i < 1 || c.r[i] == null || c.r[i - 1] == null) return null;
      const r = c.r[i], was = c.r[i - 1], low = p.level, high = 100 - p.level;
      if (pos) return (pos.dir > 0 ? r >= 50 : r <= 50) || i - pos.entryIdx >= p.max ? { exit: true } : null;
      if (was >= low && r < low) return { long: { type: 'market' } };
      if (was <= high && r > high) return { short: { type: 'market' } };
      return null;
    },
  },
];
export const strategy = (id) => STRATEGIES.find((s) => s.id === id) || STRATEGIES[0];
export const defaults = (s) => Object.fromEntries(s.params.map((p) => [p.key, p.def]));

/* ---- the replay ------------------------------------------------------------------------------ */
/**
 * bars: [{ time (seconds), open, high, low, close }] oldest first, finished candles only.
 * opts: { costPct: cost per side in percent, slipPct: slippage on breakout fills and stop exits in percent,
 *         side: 'both' | 'long' | 'short', sec: candle length in seconds }
 * Returns { trades, curve, hold, stats }. curve and hold are [{ time, value }] where 1 is the starting stake.
 */
export function run(bars, strat, params, opts = {}) {
  const cost = (opts.costPct || 0) / 100, slip = (opts.slipPct || 0) / 100, side = opts.side || 'both';
  /** A price moved against the trader by the slippage, but never outside the candle it happened in. */
  const worse = (price, dir, b) => (dir > 0 ? Math.min(b.high, price * (1 + slip)) : Math.max(b.low, price * (1 - slip)));
  const sec = opts.sec || (bars.length > 1 ? bars[1].time - bars[0].time : 60);
  const p = { ...defaults(strat), ...params };
  const trades = [], curve = [], hold = [];
  if (!bars.length) return { trades, curve, hold, stats: summarise(trades, curve, hold, bars) };
  const c = strat.prepare(bars, p, { sec });
  let equity = 1, pos = null, waiting = null;

  const open = (dir, price, j, o) => { pos = { dir, entry: price, entryIdx: j, entryTime: bars[j].time, stop: o.stop == null ? null : o.stop, target: o.target == null ? null : o.target, exitTime: waiting ? waiting.exitTime : null, exitNext: false }; waiting = null; };
  const close = (price, j, reason) => {
    const gross = pos.dir * (price - pos.entry) / pos.entry, ret = gross - 2 * cost;
    equity *= 1 + ret;
    trades.push({ dir: pos.dir, entryTime: pos.entryTime, entry: pos.entry, entryIdx: pos.entryIdx, exitTime: bars[j].time, exit: price, exitIdx: j, stop: pos.stop, target: pos.target, bars: j - pos.entryIdx, gross, ret, reason });
    pos = null;
  };

  for (let j = 0; j < bars.length; j++) {
    const b = bars[j];
    let entered = false;

    // 1. what was decided at the last close happens at this open
    if (pos && pos.exitNext) close(b.open, j, 'signal');
    if (waiting && waiting.untilTime != null && b.time >= waiting.untilTime) waiting = null;
    if (!pos && waiting && j < bars.length - 1) {                 // nothing new is opened on the very last candle
      const fills = [];
      const L = waiting.long, S = waiting.short;
      if (L) { if (L.type === 'market' || b.open >= L.price) fills.push([0, 1, b.open, L]); else if (b.high >= L.price) fills.push([L.price - b.open, 1, worse(L.price, 1, b), L]); }
      if (S) { if (S.type === 'market' || b.open <= S.price) fills.push([0, -1, b.open, S]); else if (b.low <= S.price) fills.push([b.open - S.price, -1, worse(S.price, -1, b), S]); }
      if (fills.length) { fills.sort((x, y) => x[0] - y[0]); const [, dir, price, order] = fills[0]; open(dir, price, j, order); entered = true; }
    }

    // 2. an open trade meets this candle
    if (pos) {
      const long = pos.dir > 0, stop = pos.stop, target = pos.target;
      const stopHit = stop != null && (long ? b.low <= stop : b.high >= stop), targetHit = target != null && (long ? b.high >= target : b.low <= target);
      if (!entered && stop != null && (long ? b.open <= stop : b.open >= stop)) close(b.open, j, 'stop');             // opened beyond the stop: the worse price
      else if (!entered && target != null && (long ? b.open >= target : b.open <= target)) close(b.open, j, 'target');
      else if (stopHit) close(worse(stop, -pos.dir, b), j, 'stop');                                                  // also the answer when both were touched. Selling out of a long slips down, buying back a short slips up
      else if (targetHit) close(target, j, 'target');
      else if (pos.exitTime != null && b.time + sec >= pos.exitTime) close(b.close, j, 'time');
    }

    // 3. the candle has closed: ask the rule what to do next
    if (j < bars.length - 1) {
      const d = strat.next(j, c, pos, bars, p);
      if (d) {
        if (d.exit && pos) pos.exitNext = true;
        if (d.cancel) waiting = null;
        const L = side !== 'short' ? d.long : null, S = side !== 'long' ? d.short : null;
        if ((L || S) && (!pos || pos.exitNext)) waiting = { long: L || null, short: S || null, untilTime: d.untilTime != null ? d.untilTime : bars[j + 1].time + sec, exitTime: d.exitTime != null ? d.exitTime : null };
      }
    } else if (pos) close(b.close, j, 'end');

    // 4. what the stake is worth at this close, counting an open trade at the close price
    curve.push({ time: b.time, value: pos ? equity * (1 + pos.dir * (b.close - pos.entry) / pos.entry - cost) : equity });
    hold.push({ time: b.time, value: b.close / bars[0].open });
  }
  return { trades, curve, hold, stats: summarise(trades, curve, hold, bars) };
}

/* ---- the summary -------------------------------------------------------------------------------- */
export function summarise(trades, curve, hold, bars) {
  const n = trades.length, wins = trades.filter((t) => t.ret > 0), losses = trades.filter((t) => t.ret <= 0);
  const sum = (list) => list.reduce((a, t) => a + t.ret, 0), end = curve.length ? curve[curve.length - 1].value : 1;
  let peak = 1, dd = 0; for (const pt of curve) { peak = Math.max(peak, pt.value); dd = Math.max(dd, 1 - pt.value / peak); }
  let hPeak = 1, hDd = 0; for (const pt of hold) { hPeak = Math.max(hPeak, pt.value); hDd = Math.max(hDd, 1 - pt.value / hPeak); }
  const mid = curve.length ? curve[Math.floor(curve.length / 2)].value : 1, inMarket = trades.reduce((a, t) => a + Math.max(1, t.bars), 0);
  const grossWin = sum(wins), grossLoss = -sum(losses);
  return {
    trades: n, wins: wins.length, winRate: n ? wins.length / n * 100 : null,
    net: (end - 1) * 100, hold: hold.length ? (hold[hold.length - 1].value - 1) * 100 : null,
    drawdown: dd * 100, holdDrawdown: hDd * 100,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    avg: n ? sum(trades) / n * 100 : null, avgWin: wins.length ? grossWin / wins.length * 100 : null, avgLoss: losses.length ? -grossLoss / losses.length * 100 : null,
    best: n ? Math.max(...trades.map((t) => t.ret)) * 100 : null, worst: n ? Math.min(...trades.map((t) => t.ret)) * 100 : null,
    exposure: bars.length ? Math.min(100, inMarket / bars.length * 100) : null,
    firstHalf: (mid - 1) * 100, secondHalf: (end / mid - 1) * 100,
    longs: trades.filter((t) => t.dir > 0).length, shorts: trades.filter((t) => t.dir < 0).length,
    from: bars.length ? bars[0].time : null, to: bars.length ? bars[bars.length - 1].time : null, candles: bars.length,
  };
}

/**
 * The same test with each of the two main settings nudged one step either way: a 3 by 3 table of net results.
 * If neighbours disagree wildly, the headline result owes more to luck than to the rule.
 */
export function nearby(bars, strat, params, opts) {
  const p = { ...defaults(strat), ...params }, keys = strat.params.filter((x) => x.sweep).slice(0, 2);
  if (keys.length < 2) return null;
  const around = (d) => [p[d.key] - d.step, p[d.key], p[d.key] + d.step].filter((v) => v >= d.min && v <= d.max);
  const [a, b] = keys, rows = around(a), cols = around(b);
  return {
    rowKey: a, colKey: b, rows, cols,
    cells: rows.map((rv) => cols.map((cv) => {
      const q = { ...p, [a.key]: rv, [b.key]: cv };
      if (strat.check && strat.check(q)) return null;
      const s = run(bars, strat, q, opts).stats;
      return { net: s.net, trades: s.trades, here: rv === p[a.key] && cv === p[b.key] };
    })),
  };
}

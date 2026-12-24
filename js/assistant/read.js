/* ==========================================================================
   Chart reader: turns a list of candles into plain facts about the chart.
   Direction, momentum, how much it is moving, where the price sits in its
   range, and the prices it has turned at before.

   Pure arithmetic: no page, no network, so it can be checked on its own
   (see tests/read.test.mjs). It describes what has already happened. It
   does not forecast, and nothing it returns is a recommendation.

   The assistant panel uses it two ways: the built-in assistant turns the
   result into sentences with describe(), and a connected AI model is handed
   the same numbers so it never has to guess one.
   ========================================================================== */
import { rsi as rsiSeries } from '../backtest/engine.js';

const MIN = 30;                 // candles needed before a read means anything

/** Average true range, Wilder's smoothing: how far a typical candle travels. One value per candle, null until there are n. */
export function atr(bars, n = 14) {
  const out = new Array(bars.length).fill(null); let sum = 0, prev = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], pc = i ? bars[i - 1].close : b.close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    if (i < n) { sum += tr; if (i === n - 1) prev = out[i] = sum / n; } else prev = out[i] = (prev * (n - 1) + tr) / n;
  }
  return out;
}

/** Turning points: a high (or low) that nothing within k candles either side beats. */
export function pivots(bars, k = 3) {
  const highs = [], lows = [];
  for (let i = k; i < bars.length - k; i++) {
    let hi = true, lo = true;
    for (let j = i - k; j <= i + k && (hi || lo); j++) {
      if (j === i) continue;
      // a tie goes to the earlier candle, so a flat top is counted once
      if (j < i ? bars[j].high >= bars[i].high : bars[j].high > bars[i].high) hi = false;
      if (j < i ? bars[j].low <= bars[i].low : bars[j].low < bars[i].low) lo = false;
    }
    if (hi) highs.push({ i, time: bars[i].time, price: bars[i].high });
    if (lo) lows.push({ i, time: bars[i].time, price: bars[i].low });
  }
  return { highs, lows };
}

/**
 * The chart as a zigzag: its turning points in time order, strictly alternating high, low, high, low.
 * Where two highs (or two lows) come in a row, the more extreme one is kept. This is the outline that
 * chart patterns are read from. Returns [{ i, time, price, kind: 'high' | 'low' }], oldest first.
 */
export function zigzag(bars, k = 3) {
  const p = pivots(bars, k), all = [...p.highs.map((x) => ({ ...x, kind: 'high' })), ...p.lows.map((x) => ({ ...x, kind: 'low' }))].sort((a, b) => a.i - b.i || (a.kind === 'high' ? -1 : 1));
  const out = [];
  for (const q of all) {
    const last = out[out.length - 1];
    if (last && last.kind === q.kind) { if (q.kind === 'high' ? q.price > last.price : q.price < last.price) out[out.length - 1] = q; } else out.push(q);
  }
  return out;
}

/** Group prices that sit within `tol` of each other into one level. Returns [{ price, touches, lastTime, highs, lows }], lowest first. */
export function cluster(points, tol) {
  const sorted = [...points].sort((a, b) => a.price - b.price), out = [];
  let g = null;
  for (const p of sorted) {
    if (g && p.price - g.sum / g.touches <= tol) { g.sum += p.price; g.touches++; g.lastTime = Math.max(g.lastTime, p.time); g[p.kind]++; }
    else { g = { sum: p.price, touches: 1, lastTime: p.time, highs: 0, lows: 0 }; g[p.kind]++; out.push(g); }
  }
  return out.map((x) => ({ price: x.sum / x.touches, touches: x.touches, lastTime: x.lastTime, highs: x.highs, lows: x.lows }));
}

/**
 * A line through two turning points that the price has respected since:
 * under the lows when the chart is rising, over the highs when it is falling.
 * Returns { kind: 'support' | 'resistance', t1, p1, t2, p2, touches } or null when no clean line exists.
 */
export function trendline(bars, piv, direction, tol) {
  if (direction !== 'up' && direction !== 'down') return null;
  const up = direction === 'up', pts = up ? piv.lows : piv.highs, n = bars.length;
  const edge = (b) => (up ? b.low : b.high);
  for (let bi = pts.length - 1; bi >= Math.max(1, pts.length - 3); bi--) {        // anchor on one of the three latest turning points
    const b = pts[bi];
    for (let ai = 0; ai < bi; ai++) {                                              // the earliest partner gives the longest line
      const a = pts[ai];
      if (b.i - a.i < 5 || (up ? b.price <= a.price : b.price >= a.price)) continue;
      const slope = (b.price - a.price) / (b.i - a.i), at = (i) => a.price + slope * (i - a.i);
      let ok = true, touches = 0;
      for (let i = a.i; i < n && ok; i++) {
        const gap = up ? edge(bars[i]) - at(i) : at(i) - edge(bars[i]);
        if (gap < -tol) ok = false; else if (Math.abs(gap) <= tol) touches++;
      }
      if (ok) return { kind: up ? 'support' : 'resistance', t1: a.time, p1: a.price, t2: b.time, p2: b.price, touches };
    }
  }
  return null;
}

/**
 * Read a chart. bars: [{ time (seconds), open, high, low, close, volume }], oldest first.
 * Returns { ok: false, why } when there is too little to go on, otherwise the facts below.
 */
export function read(bars) {
  const n = bars ? bars.length : 0;
  if (n < MIN) return { ok: false, n, why: n ? 'only ' + n + ' candles are loaded and a read needs ' + MIN : 'no candles are loaded' };
  const closes = bars.map((b) => b.close), last = closes[n - 1];
  const atrs = atr(bars, 14), atrNow = atrs[n - 1];

  // direction over the last 50 candles: the net change, and how much of the travelling went towards it
  const w = Math.min(50, n), from = closes[n - w], net = last - from;
  let path = 0; for (let i = n - w + 1; i < n; i++) path += Math.abs(closes[i] - closes[i - 1]);
  const efficiency = path > 0 ? Math.abs(net) / path : 0;                         // 1 = a straight line, near 0 = all back-and-forth
  const direction = efficiency < 0.12 || Math.abs(net) < atrNow ? 'sideways' : net > 0 ? 'up' : 'down';
  const avg = (k) => { if (n < k) return null; let s = 0; for (let i = n - k; i < n; i++) s += closes[i]; return s / k; };
  const ma20 = avg(20), ma50 = avg(50);

  // how busy: the typical candle now against this chart's own usual
  const hist = atrs.slice(Math.max(14, n - 120)).filter((v) => v != null).sort((a, b) => a - b), usual = hist[Math.floor(hist.length / 2)] || atrNow;
  const busy = usual > 0 ? atrNow / usual : 1;

  // where the price sits between the highest high and lowest low on the chart
  let hi = bars[0], lo = bars[0];
  for (const b of bars) { if (b.high > hi.high) hi = b; if (b.low < lo.low) lo = b; }
  const height = hi.high - lo.low;

  // prices it has turned at before
  const piv = pivots(bars, n >= 200 ? 4 : 3), tol = 0.5 * atrNow;
  const groups = cluster([...piv.highs.map((p) => ({ ...p, kind: 'highs' })), ...piv.lows.map((p) => ({ ...p, kind: 'lows' }))], tol);
  const pickSide = (side, want = 2) => {
    const near = groups.filter((g) => (side > 0 ? g.price > last + 0.15 * atrNow : g.price < last - 0.15 * atrNow)).sort((a, b) => Math.abs(a.price - last) - Math.abs(b.price - last));
    const strong = near.filter((g) => g.touches >= 2).slice(0, want);
    for (const g of near) { if (strong.length >= want) break; if (!strong.includes(g)) strong.push(g); }
    return strong.sort((a, b) => Math.abs(a.price - last) - Math.abs(b.price - last));
  };

  // volume of the last finished candle against the 20 before it
  let volume = null;
  if (bars.some((b) => b.volume > 0) && n >= 23) {
    let s = 0; for (let i = n - 22; i < n - 2; i++) s += bars[i].volume;
    const usualVol = s / 20, lastVol = bars[n - 2].volume;
    if (usualVol > 0) volume = { last: lastVol, usual: usualVol, ratio: lastVol / usualVol };
  }

  return {
    ok: true, n, last, from: bars[0].time, to: bars[n - 1].time,
    trend: { direction, window: w, changePct: from ? net / from * 100 : 0, efficiency, steady: efficiency >= 0.3, ma20, ma50 },
    momentum: { rsi: rsiSeries(closes, 14)[n - 1] },
    movement: { atr: atrNow, atrPct: last ? atrNow / last * 100 : 0, busy, state: busy < 0.75 ? 'quiet' : busy > 1.35 ? 'busy' : 'normal' },
    range: { high: hi.high, highTime: hi.time, low: lo.low, lowTime: lo.time, position: height > 0 ? (last - lo.low) / height * 100 : 50 },
    levels: { above: pickSide(1), below: pickSide(-1), resistance: pickSide(1, 3), support: pickSide(-1, 3) },       // resistance and support: up to three a side, nearest first
    line: trendline(bars, piv, direction, 0.25 * atrNow),
    swings: { highs: piv.highs.slice(-6), lows: piv.lows.slice(-6) },            // the latest turning points, oldest first
    volume,
  };
}

/* ---- structure, liquidity and RSI marks ----------------------------------------- */
/**
 * Breaks of structure. Walks the candles in order, keeping the latest swing high and the latest swing low
 * (a swing counts once the k candles after it have closed). A candle that closes above the latest swing high
 * is a break up; one that closes below the latest swing low is a break down. A wick through is not a break.
 * A break in the same direction as the one before it is a 'bos' (break of structure); the first break the
 * other way is a 'choch' (change of character).
 * Returns { events: [{ kind, dir, price, pivotTime, pivotIndex, time, index }] oldest first, trend: 'up' | 'down' | null,
 *           high, low } where high and low are the latest swings not yet closed through (or null).
 */
export function structure(bars, k = 3) {
  const piv = pivots(bars, k), events = [];
  let hi = null, lo = null, trend = null, h = 0, l = 0;
  const hit = (dir, p, j) => { events.push({ kind: trend && trend !== dir ? 'choch' : 'bos', dir, price: p.price, pivotTime: p.time, pivotIndex: p.i, time: bars[j].time, index: j }); trend = dir; };
  for (let j = 0; j < bars.length; j++) {
    while (h < piv.highs.length && piv.highs[h].i + k <= j) hi = piv.highs[h++];
    while (l < piv.lows.length && piv.lows[l].i + k <= j) lo = piv.lows[l++];
    if (hi && bars[j].close > hi.price) { hit('up', hi, j); hi = null; }
    if (lo && bars[j].close < lo.price) { hit('down', lo, j); lo = null; }
  }
  return { events, trend, high: hi, low: lo };
}

/**
 * "Liquidity" as chart traders use the word: swing highs above the price and swing lows below it that no later
 * candle has traded through, which is where stop orders tend to collect. Highs (or lows) within `tol` of each
 * other are counted together as equal highs (or lows). This is read from candles alone: no real orders are seen.
 * Returns { above, below } as [{ price, touches, firstTime, lastTime }], nearest the last price first, and
 * sweeps: [{ side: 'high' | 'low', price, pivotTime, time, index }] oldest first, for each swing whose first candle
 * through it closed back on the near side (a wick through, not a close through).
 */
export function liquidity(bars, k = 3, tol = 0) {
  const n = bars.length, out = { above: [], below: [], sweeps: [] };
  if (!n) return out;
  const piv = pivots(bars, k), last = bars[n - 1].close, open = { high: [], low: [] };
  for (const [side, pts] of [['high', piv.highs], ['low', piv.lows]]) for (const p of pts) {
    const up = side === 'high';
    let j = p.i + 1;
    while (j < n && (up ? bars[j].high <= p.price : bars[j].low >= p.price)) j++;
    if (j === n) open[side].push(p);
    else if (up ? bars[j].close < p.price : bars[j].close > p.price) out.sweeps.push({ side, price: p.price, pivotTime: p.time, time: bars[j].time, index: j });
  }
  const pools = (pts, up) => {
    const sorted = [...pts].sort((a, b) => a.price - b.price), groups = [];
    for (const p of sorted) {
      const g = groups[groups.length - 1];
      if (g && p.price - g.top <= tol) { g.top = p.price; g.touches++; g.firstTime = Math.min(g.firstTime, p.time); g.lastTime = Math.max(g.lastTime, p.time); }
      else groups.push({ bottom: p.price, top: p.price, touches: 1, firstTime: p.time, lastTime: p.time });
    }
    // stops sit beyond the outermost of a group: its highest high, or its lowest low
    return groups.map((g) => ({ price: up ? g.top : g.bottom, touches: g.touches, firstTime: g.firstTime, lastTime: g.lastTime }));
  };
  out.above = pools(open.high, true).filter((x) => x.price > last).sort((a, b) => a.price - b.price);
  out.below = pools(open.low, false).filter((x) => x.price < last).sort((a, b) => b.price - a.price);
  out.sweeps.sort((a, b) => a.index - b.index);
  return out;
}

/**
 * What RSI has done on this chart. bands: each stretch it spent at 70 or above ('top') or at 30 or below ('bottom'),
 * with the candle where it was most extreme. divergences: the latest pair of swing highs where the price made a
 * higher high on a lower RSI ('highs'), and the latest pair of swing lows where it made a lower low on a higher RSI ('lows').
 * Returns { now, bands: [{ kind, fromIndex, toIndex, fromTime, toTime, index, time, rsi, open }] oldest first,
 *           divergences: [{ kind, a: { index, time, price, rsi }, b: {...} }] }. open: the stretch is still running.
 */
export function rsiMarks(bars, n = 14, k = 3) {
  const r = rsiSeries(bars.map((b) => b.close), n), len = bars.length, runs = [];
  let run = null;
  for (let i = 0; i < len; i++) {
    const kind = r[i] == null ? null : r[i] >= 70 ? 'top' : r[i] <= 30 ? 'bottom' : null;
    if (run && run.kind !== kind) { runs.push(run); run = null; }
    if (!kind) continue;
    if (!run) run = { kind, from: i, to: i, peak: i };
    run.to = i;
    if (kind === 'top' ? r[i] > r[run.peak] : r[i] < r[run.peak]) run.peak = i;
  }
  if (run) runs.push(run);
  const bands = runs.map((x) => ({ kind: x.kind, fromIndex: x.from, toIndex: x.to, fromTime: bars[x.from].time, toTime: bars[x.to].time, index: x.peak, time: bars[x.peak].time, rsi: r[x.peak], open: x.to === len - 1 }));

  const piv = pivots(bars, k), divergences = [], at = (p) => ({ index: p.i, time: p.time, price: p.price, rsi: r[p.i] });
  for (const [kind, pts] of [['highs', piv.highs], ['lows', piv.lows]]) {
    for (let j = pts.length - 1; j >= Math.max(1, pts.length - 3); j--) {                 // the three latest pairs, newest first
      const a = pts[j - 1], b = pts[j], ra = r[a.i], rb = r[b.i];
      if (ra == null || rb == null) continue;
      if (kind === 'highs' ? b.price > a.price && rb < ra - 3 && ra >= 55 : b.price < a.price && rb > ra + 3 && ra <= 45) { divergences.push({ kind, a: at(a), b: at(b) }); break; }
    }
  }
  return { now: len ? r[len - 1] : null, bands, divergences };
}

/* ---- sentences -------------------------------------------------------------- */
const span = (sec) => (sec >= 2 * 86400 ? Math.round(sec / 86400) + ' days' : sec >= 2 * 3600 ? Math.round(sec / 3600) + ' hours' : Math.round(sec / 60) + ' minutes');
const signed = (v, dp = 2) => (v > 0 ? '+' : v < 0 ? '\u2212' : '') + Math.abs(v).toFixed(dp) + '%';
const times = (k) => (k === 1 ? 'once' : k === 2 ? 'twice' : k + ' times');

/**
 * The read as short labelled lines for the panel: [{ label, text }].
 * ctx: { ticker, tf, price(v) -> formatted string, fresh: one sentence about where the data comes from }.
 */
export function describe(r, ctx) {
  const p = ctx.price, out = [];
  if (!r.ok) return [{ label: 'No read', text: 'I can\u2019t read this chart yet: ' + r.why + '.' }];
  out.push({ label: ctx.ticker + ' \u00b7 ' + ctx.tf, text: r.n + ' candles covering about ' + span(r.to - r.from) + '. Last price ' + p(r.last) + '.' + (ctx.fresh ? ' ' + ctx.fresh : '') });

  const t = r.trend, word = t.direction === 'sideways' ? 'Sideways' : t.direction === 'up' ? 'Up' : 'Down';
  let trend = word + '. Over the last ' + t.window + ' candles the price changed ' + signed(t.changePct) + (t.direction === 'sideways' ? ', with most of the movement cancelling out.' : t.steady ? ', and it got there fairly directly.' : ', with a lot of back-and-forth on the way.');
  if (t.ma20 != null) {
    const a20 = r.last >= t.ma20 ? 'above' : 'below';
    trend += t.ma50 == null ? ' It is ' + a20 + ' its 20-candle average (' + p(t.ma20) + ').'
      : (r.last >= t.ma20) === (r.last >= t.ma50) ? ' It is ' + a20 + ' both its 20 and 50-candle averages (' + p(t.ma20) + ', ' + p(t.ma50) + ').'
        : ' It is ' + a20 + ' its 20-candle average (' + p(t.ma20) + ') but ' + (r.last >= t.ma50 ? 'above' : 'below') + ' the 50 (' + p(t.ma50) + ').';
  }
  out.push({ label: 'Direction', text: trend });

  const rsi = r.momentum.rsi;
  if (rsi != null) out.push({ label: 'Momentum', text: 'RSI(14) is ' + rsi.toFixed(0) + (rsi >= 70 ? ', in the top band. Above 70 is the zone traders call overbought: recent gains have been large next to recent losses.' : rsi <= 30 ? ', in the bottom band. Below 30 is the zone traders call oversold: recent losses have been large next to recent gains.' : rsi >= 55 ? ', in the upper half: gains have outweighed losses lately.' : rsi <= 45 ? ', in the lower half: losses have outweighed gains lately.' : ', about the middle: gains and losses have been even lately.') });

  const m = r.movement;
  out.push({ label: 'Movement', text: 'A typical candle covers ' + p(m.atr) + ' (' + m.atrPct.toFixed(2) + '% of the price). That is ' + (m.state === 'quiet' ? 'quieter than' : m.state === 'busy' ? 'busier than' : 'about normal for') + ' this chart' + (m.state === 'normal' ? '.' : '\u2019s usual.') + (r.volume ? ' The last finished candle traded ' + (r.volume.ratio >= 1.5 ? r.volume.ratio.toFixed(1) + ' times its usual volume.' : r.volume.ratio <= 0.6 ? 'well under its usual volume.' : 'about its usual volume.') : '') });

  const g = r.range, pos = Math.round(g.position);
  out.push({ label: 'Range', text: 'The chart runs from ' + p(g.low) + ' to ' + p(g.high) + '. The price is ' + pos + '% of the way up: ' + (pos >= 85 ? 'close to the top.' : pos <= 15 ? 'close to the bottom.' : pos >= 60 ? 'in the upper part.' : pos <= 40 ? 'in the lower part.' : 'near the middle.') });

  const lvl = (list) => list.map((x) => p(x.price) + ' (turned there ' + times(x.touches) + ')').join(', ');
  const above = r.levels.above, below = r.levels.below;
  out.push({ label: 'Levels', text: (above.length ? 'Above: ' + lvl(above) + '. ' : 'Nothing above: the price is at the top of what is loaded. ') + (below.length ? 'Below: ' + lvl(below) + '.' : 'Nothing below: the price is at the bottom of what is loaded.') });

  if (r.line) out.push({ label: 'Trend line', text: 'A line ' + (r.line.kind === 'support' ? 'under the lows' : 'over the highs') + ' from ' + p(r.line.p1) + ' to ' + p(r.line.p2) + ' has held since. Ask me to draw the trend to see it.' });
  out.push({ label: '', text: 'This describes what the chart has done. It is not a forecast, and not advice.' });
  return out;
}

/** The same read as compact numbers for an AI model: rounded, no nulls. */
export function facts(r, dp = 2) {
  if (!r.ok) return { ok: false, why: r.why };
  const f = (v) => (v == null ? null : +v.toFixed(dp)), lv = (x) => ({ price: f(x.price), times_turned_there: x.touches });
  return {
    candles: r.n, last_price: f(r.last),
    direction_last_50_candles: r.trend.direction, change_pct_last_50_candles: +r.trend.changePct.toFixed(2), directness_0_to_1: +r.trend.efficiency.toFixed(2),
    average_20: f(r.trend.ma20), average_50: f(r.trend.ma50), rsi_14: r.momentum.rsi == null ? null : Math.round(r.momentum.rsi),
    typical_candle_range: f(r.movement.atr), typical_candle_range_pct: +r.movement.atrPct.toFixed(2), activity_vs_usual: r.movement.state,
    chart_high: f(r.range.high), chart_low: f(r.range.low), position_in_range_pct: Math.round(r.range.position),
    levels_above: r.levels.above.map(lv), levels_below: r.levels.below.map(lv),
    recent_swing_highs: r.swings.highs.map((x) => ({ time: iso(x.time), price: f(x.price) })), recent_swing_lows: r.swings.lows.map((x) => ({ time: iso(x.time), price: f(x.price) })),
    chart_high_time: iso(r.range.highTime), chart_low_time: iso(r.range.lowTime),
    trend_line: r.line ? { kind: r.line.kind, from: { time: iso(r.line.t1), price: f(r.line.p1) }, to: { time: iso(r.line.t2), price: f(r.line.p2) } } : null,
    last_candle_volume_vs_usual: r.volume ? +r.volume.ratio.toFixed(2) : null,
  };
}
export const iso = (sec) => new Date(sec * 1000).toISOString().slice(0, 16) + 'Z';

/** Retracement prices between a low and a high. When the high came last (an up move) they are measured back down from it, otherwise up from the low. */
export const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export function fib(low, high, upMove = true) {
  return FIB.map((k) => ({ ratio: k, price: upMove ? high - (high - low) * k : low + (high - low) * k }));
}

/** Open, high, low and close of one calendar day in this computer's own time zone. daysAgo: 0 is today, 1 yesterday. null when no candle falls in it. */
export function dayStats(bars, daysAgo = 0, now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - daysAgo);
  const from = d.getTime() / 1000, e = new Date(d); e.setDate(e.getDate() + 1);
  const to = e.getTime() / 1000, inside = bars.filter((b) => b.time >= from && b.time < to);
  if (!inside.length) return null;
  let hi = inside[0], lo = inside[0];
  for (const b of inside) { if (b.high > hi.high) hi = b; if (b.low < lo.low) lo = b; }
  return { from, to, candles: inside.length, open: inside[0].open, openTime: inside[0].time, high: hi.high, highTime: hi.time, low: lo.low, lowTime: lo.time, close: inside[inside.length - 1].close, closeTime: inside[inside.length - 1].time };
}

/* ==========================================================================
   The assistant's hands: everything it can do to the terminal, as a list of
   tools. The built-in assistant and a connected AI model both act through
   this one list, so they can do exactly the same things and nothing else:
   open charts, read the candles on screen, draw on the chart, mark liquidity,
   breaks of structure, support, resistance and RSI, set price
   alerts, compare markets, check several timeframes, list what is moving,
   run the backtester and change what the screen shows. There is no tool
   here that places an order, because the terminal cannot.

   Each tool: { name, description, parameters (JSON schema), run(args) }.
   run() resolves to { ok, did, error, data }:
     did    a short receipt shown to the user ("Opened BTCUSD 15m")
     error  what went wrong, in plain words
     data   facts handed back to an AI model

   The four structure marks (liquidity, breaks of structure, support and
   resistance, RSI) live in marks.js and are added to the same list.

   To add a tool: add an object to the list in makeTools(). An AI model sees
   it straight away; teach the built-in assistant a phrase for it in local.js.
   ========================================================================== */
import { TAGS, TIMEFRAMES } from '../config.js';
import { fmt } from '../util.js';
import { Shapes, PENS } from '../ui/drawings.js';
import { read, facts, iso, fib, dayStats, zigzag } from './read.js';
import { markTools } from './marks.js';
import { STRATEGIES } from '../backtest/engine.js';
import { sessionsNow } from '../ui/side.js';
import { THEMES, theme } from '../theme.js';

const TF_IDS = TIMEFRAMES.map((t) => t.id);
export const tfId = (text) => TF_IDS.find((id) => id.toLowerCase() === String(text || '').trim().toLowerCase()) || null;
const COLOR = { type: 'string', enum: Object.keys(PENS), description: 'Pen colour. Leave out for yellow.' };
const clip = (s, n = 60) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

/** One sentence on where a market's numbers come from, so a read never passes off late data as live. */
export function freshness(m, tag, chart = true) {
  if (tag === 'LIVE') return 'Live from Kraken.';
  if (tag === '30S') return m.spotCandles && chart ? 'Spot from xaus.com, refreshed every 30 seconds. These candles are built from 5-minute samples, so their wicks are approximate.' : 'Spot from xaus.com, refreshed every 30 seconds.';
  if (tag === 'DELAYED') return 'From xaus.com\u2019s candle feed, which runs behind the market by an amount the source does not state.';
  if (tag === 'TOKEN') return 'A token price from Kraken: it tracks the real asset but can sit away from it, most of all when that market is closed.';
  if (tag === 'OLD') return 'The feed has stopped sending fresh prices, so the latest candle may be out of date.';
  if (tag === 'WIDE') return 'A thin market: the last price may be old.';
  if (tag === 'OFF' || tag === 'WAIT') return 'The feed is not sending prices right now.';
  return '';
}

/**
 * env, from app.js: { market, bus, active() -> the chart panel in use, pick(id, tf), workspace(name), ws() -> current workspace,
 *                     cells() -> the four grid charts, source(src) }
 */
export function makeTools(env) {
  const { market, bus } = env;
  const panel = () => env.active();
  const dp = () => (panel().dp == null ? 2 : panel().dp);
  const price = (v) => fmt.price(v, dp());
  const round = (v) => +(+v).toFixed(Math.min(8, dp()));
  const ok = (did, data) => ({ ok: true, did, data: data === undefined ? { done: did } : data });
  const fail = (error) => ({ ok: false, error, data: { error } });

  /** Find a market from loose text: "bitcoin", "BTC/USD", "btcusd", "Apple", "S&P 500". */
  function find(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    for (const v of [t, t.replace(/[\/\s\-_.]/g, ''), t.replace(/[\/\s\-]?usd[t]?$/i, ''), t.replace(/&/g, ' and '), t.split(/\s+/)[0]]) {
      const m = v && market.resolve(v);
      if (m) return m;
    }
    return null;
  }
  /** Resolves when the given panel has finished loading (or failing to load) its candles. Ask before starting the load. */
  const loaded = (p, ms = 12000) => new Promise((done) => {
    const timer = setTimeout(() => { off(); done(false); }, ms);
    const off = bus.on('bars', (e) => { if (e.key === p.key) { off(); clearTimeout(timer); done(true); } });
  });

  /** What is on the chart right now. */
  function state() {
    const p = panel(), m = market.get(p.id), q = market.quote(p.id), tag = market.tag(m, q), native = p.source() === 'native';
    return { market: m.ticker, name: m.name, timeframe: p.tf, chart_source: native ? 'native' : 'tradingview', data_tag: tag, data_note: TAGS[tag] || '', fresh: freshness(m, tag),
      price: q && q.last != null ? q.last : null, change_today_pct: q && q.pct != null ? +q.pct.toFixed(2) : null, candles_loaded: native ? p.bars.length : 0 };
  }
  /** The candles on screen, read. { r (the read), s (state), ctx (for describe()) } or { error }. */
  function look() {
    const p = panel(), m = market.get(p.id), s = state();
    if (!market.can(m).candles) return { error: m.ticker + ' is a chart-only market here: its chart is TradingView\u2019s own, and I can\u2019t see inside it. Pick a market with its own candles (anything not tagged CHART).' };
    if (p.source() !== 'native') return { error: 'The chart is showing TradingView\u2019s view, which I can\u2019t see inside. Switch it to Native (type native in the command line, or ask me to) and I can read it.' };
    return { r: read(p.bars), s, ctx: { ticker: m.ticker, tf: p.tf, price, fresh: s.fresh } };
  }
  /** Drawing needs the terminal's own chart: switch to it if the market has one. Returns an error string, or '' with an optional note. */
  async function nativeFirst() {
    const p = panel(), m = market.get(p.id);
    if (!market.can(m).candles) return { error: m.ticker + ' is a chart-only market: its chart is TradingView\u2019s own, so I can\u2019t draw on it. The same request works on a market with its own candles: add \u201con gold\u201d or \u201con bitcoin\u201d to it.' };
    if (p.source() === 'native') return p.bars.length ? { note: '' } : { error: 'The candles have not loaded, so there is nothing to draw on yet.' };
    const wait = loaded(p); p.setSource('native'); await wait;
    return p.bars.length ? { note: ' Switched the chart to Native so the drawing shows.' } : { error: 'I switched the chart to Native to draw on it, but its candles did not load.' };
  }
  /** Seconds since 1970 from an ISO time, a number, or nothing (the latest candle). */
  function when(v) {
    const bars = panel().bars, last = bars.length ? bars[bars.length - 1].time : Math.floor(Date.now() / 1000);
    if (v == null || v === '') return last;
    if (typeof v === 'number' && isFinite(v)) return v > 1e11 ? Math.floor(v / 1000) : v;
    const text = String(v).trim(), ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : text.replace(' ', 'T') + 'Z');
    return isFinite(ms) ? Math.floor(ms / 1000) : last;
  }
  const good = (v) => typeof v === 'number' && isFinite(v) && v > 0;
  /** "which is 4.1% above the last price" when a drawing is far from the price: catches a mistyped number. */
  function distance(v) {
    const b = panel().bars, last = b.length ? b[b.length - 1].close : null;
    if (!last) return '';
    const pct = (v - last) / last * 100;
    return Math.abs(pct) >= 3 ? ', which is ' + Math.abs(pct).toFixed(Math.abs(pct) >= 10 ? 0 : 1) + '% ' + (pct > 0 ? 'above' : 'below') + ' the last price' : '';
  }
  const add = (shape) => Shapes.add(panel().id, { by: env.by || 'assistant', ...shape }, bus);
  /** The candle that holds a moment in time (the last one that had opened by then). */
  function candleAt(t) {
    const bars = panel().bars; let lo = 0, hi = bars.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].time <= t) lo = mid; else hi = mid - 1; }
    return bars[lo];
  }
  /** A candle's time in this computer's own time zone, the way the chart's axis shows it. */
  const stamp = (sec) => new Date(sec * 1000).toLocaleString('en-GB', panel().tfObj().sec >= 86400 ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const already = (test) => Shapes.list(panel().id).some(test);
  /** A few words when a moment is outside what the chart is showing, so a mark that cannot be seen is not a mystery. */
  function offView(t) {
    try { const r = panel().chart.timeScale().getVisibleRange(); return r && t < r.from ? ' It is further back than the chart is showing: drag the chart to the right to see it.' : r && t > r.to ? ' It is to the right of what the chart is showing.' : ''; } catch (e) { return ''; }
  }
  const pen = (c) => (PENS[c] ? c : undefined);
  /** A market's latest quote. A Kraken market nobody is watching yet has none, so ask for it and give it a moment. */
  async function priced(m) {
    const have = () => { const q = market.quote(m.id); return q && q.last != null ? q : null; };
    if (have() || m.feed !== 'kraken') return market.quote(m.id);
    market.watch(m.id);
    await new Promise((done) => { const off = bus.on('quote', (id) => { if (id === m.id && have()) { off(); clearTimeout(timer); done(); } }); const timer = setTimeout(() => { off(); done(); }, 2500); });
    return market.quote(m.id);
  }

  const list = [
    {
      name: 'open_chart',
      description: 'Put a market on the chart. Use it whenever the user asks to open, show, load or switch to a market or timeframe. Returns what is now on the chart.',
      parameters: { type: 'object', properties: { market: { type: 'string', description: 'Name or ticker as the user said it, for example "bitcoin", "gold", "AAPL", "EUR/USD". Leave out to keep the current market and only change the timeframe.' }, timeframe: { type: 'string', enum: TF_IDS, description: 'Candle size. Leave out to keep the current one.' } } },
      async run({ market: text, timeframe } = {}) {
        const p = panel(), tf = tfId(timeframe);
        const m = text ? find(text) : market.get(p.id);
        if (!m) return fail('No market here matches \u201c' + clip(text, 40) + '\u201d. Try its ticker, or a name like gold, bitcoin or apple.');
        if (!text && !tf) return fail('Say which market or timeframe to open.');
        const wait = loaded(p); env.pick(m.id, tf || undefined); await wait;
        const now = panel(), s = state();
        if (!market.can(m).candles) return ok('Opened ' + m.ticker + ' on TradingView\u2019s chart (it has no candle feed here, so I can\u2019t read or draw on it).', s);
        if (now.source() === 'native' && !now.bars.length) return { ok: false, error: m.ticker + ' ' + now.tf + ' is selected, but its candles did not load. The feed status report (the lights in the top bar) says why.', data: s };
        return ok('Opened ' + m.ticker + ' ' + now.tf + (tf && now.tf !== tf ? ' (it has no ' + tf + ' candles here, so this is the nearest)' : '') + '.', s);
      },
    },
    {
      name: 'open_grid',
      description: 'Arrange the Grid workspace: two to six tiles side by side, each a market on a timeframe. Use it for several markets at once, or for one market on several timeframes (repeat the market with a different timeframe in each tile).',
      parameters: { type: 'object', properties: { tiles: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'object', properties: { market: { type: 'string', description: 'Name or ticker.' }, timeframe: { type: 'string', enum: TF_IDS } }, required: ['market'] } } }, required: ['tiles'] },
      async run({ tiles, markets, timeframe } = {}) {
        // the older shape (a list of markets and one timeframe) still works
        const asked = Array.isArray(tiles) ? tiles : Array.isArray(markets) ? markets.map((m) => ({ market: m, timeframe })) : [];
        const found = [], missed = [];
        for (const t of asked.slice(0, 6)) { const m = t && find(t.market); if (m) found.push({ m, tf: tfId(t.timeframe) }); else missed.push(clip(t && t.market, 30)); }
        if (found.length < 2) return fail(missed.length ? 'I could not find ' + missed.map((x) => '\u201c' + x + '\u201d').join(' or ') + ', so there are not two tiles to put side by side.' : 'Name at least two tiles for the grid.');
        env.workspace('grid');
        env.arrange(found.map((f) => ({ id: f.m.id, tf: f.tf || undefined })));
        // say what each tile really ended up as: a market without its own candles on a timeframe is shown on TradingView's chart
        const now = env.cells().slice(0, found.length), same = found.every((f) => f.m === found[0].m);
        const word = (c) => (same ? '' : market.get(c.id).ticker + ' ') + c.tf + (c.source() === 'tv' ? ' (TradingView)' : '');
        const tv = now.filter((c) => c.source() === 'tv').length;
        return ok('Set the grid to ' + (same ? found[0].m.ticker + ' on ' : '') + now.map(word).join(', ') + '.'
          + (tv ? ' ' + (tv === now.length ? 'These are' : 'The ones marked are') + ' TradingView\u2019s own chart, which I can\u2019t read or draw on' + (tv === now.length ? '.' : ': the terminal has no candles of its own for that market on that timeframe.') : '')
          + (missed.length ? ' No market matched ' + missed.map((x) => '\u201c' + x + '\u201d').join(', ') + '.' : ''), { tiles: now.map((c) => ({ market: market.get(c.id).ticker, timeframe: c.tf, chart_source: c.source() === 'tv' ? 'tradingview' : 'native' })) });
      },
    },
    {
      name: 'read_chart',
      description: 'Get the facts about the chart on screen: market, timeframe, how fresh the data is, direction, momentum, typical movement, range, the levels the price has turned at, and the most recent candles. Call this before describing or analysing a chart, and after opening a new one.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const v = look();
        if (v.error) return fail(v.error);
        const p = panel(), f = facts(v.r, dp());
        if (!v.r.ok) return fail('I can\u2019t read this chart yet: ' + v.r.why + '.');
        return { ok: true, did: 'Read ' + v.s.market + ' ' + v.s.timeframe + ' (' + v.r.n + ' candles).', data: { ...v.s, reading: f, recent_candles_time_open_high_low_close: p.bars.slice(-24).map((b) => [iso(b.time), b.open, b.high, b.low, b.close]), drawings_on_chart: Shapes.list(p.id).map((s) => Shapes.words(s, price)) }, read: v };
      },
    },
    {
      name: 'draw_level',
      description: 'Draw a horizontal line across the chart at a price, with an optional short label.',
      parameters: { type: 'object', properties: { price: { type: 'number' }, label: { type: 'string', description: 'A few words, for example "support" or "yesterday\u2019s high".' }, color: COLOR }, required: ['price'] },
      async run({ price: v, label, color } = {}) {
        if (!good(v)) return fail('A level needs a price above zero.');
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const s = add({ kind: 'level', price: round(v), text: clip(label, 40), pen: pen(color) });
        return ok('Drew a level at ' + price(s.price) + (s.text ? ' \u201c' + s.text + '\u201d' : '') + distance(s.price) + '.' + n.note);
      },
    },
    {
      name: 'draw_line',
      description: 'Draw a straight line between two points on the chart, for example a trend line under two lows. Times are ISO 8601 in UTC, as given by read_chart.',
      parameters: { type: 'object', properties: { from_time: { type: 'string' }, from_price: { type: 'number' }, to_time: { type: 'string' }, to_price: { type: 'number' }, label: { type: 'string' }, extend: { type: 'boolean', description: 'Carry the line on to the right edge of the chart. Default true.' }, color: COLOR }, required: ['from_time', 'from_price', 'to_time', 'to_price'] },
      async run({ from_time, from_price, to_time, to_price, label, extend, color } = {}) {
        if (!good(from_price) || !good(to_price)) return fail('A line needs two prices above zero.');
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        let a = { t: when(from_time), p: round(from_price) }, b = { t: when(to_time), p: round(to_price) };
        if (a.t === b.t) return fail('A line needs two different times.');
        if (a.t > b.t) [a, b] = [b, a];
        add({ kind: 'line', t1: a.t, p1: a.p, t2: b.t, p2: b.p, text: clip(label, 40), extend: extend !== false, pen: pen(color) });
        return ok('Drew a line from ' + price(a.p) + ' to ' + price(b.p) + '.' + n.note);
      },
    },
    {
      name: 'draw_zone',
      description: 'Shade a horizontal band between two prices.',
      parameters: { type: 'object', properties: { low: { type: 'number' }, high: { type: 'number' }, label: { type: 'string' }, color: COLOR }, required: ['low', 'high'] },
      async run({ low, high, label, color } = {}) {
        if (!good(low) || !good(high) || low === high) return fail('A zone needs two different prices above zero.');
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const lo = round(Math.min(low, high)), hi = round(Math.max(low, high));
        add({ kind: 'zone', p1: lo, p2: hi, text: clip(label, 40), pen: pen(color) });
        return ok('Shaded a zone from ' + price(lo) + ' to ' + price(hi) + distance((lo + hi) / 2) + '.' + n.note);
      },
    },
    {
      name: 'add_note',
      description: 'Write a short note on the chart, pinned to a price and time. Leave price and time out to pin it to the latest candle.',
      parameters: { type: 'object', properties: { text: { type: 'string', description: 'Up to about 60 characters.' }, price: { type: 'number' }, time: { type: 'string', description: 'ISO 8601, UTC. Leave out for the latest candle.' }, color: COLOR }, required: ['text'] },
      async run({ text, price: v, time, color } = {}) {
        const words = clip(text);
        if (!words) return fail('A note needs some words.');
        if (v != null && !good(v)) return fail('The note\u2019s price has to be above zero.');
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const bars = panel().bars, last = bars[bars.length - 1];
        const s = add({ kind: 'note', t: when(time), p: round(v == null ? last.high : v), text: words, pen: pen(color) });
        return ok('Wrote \u201c' + words + '\u201d on the chart at ' + price(s.p) + '.' + n.note);
      },
    },
    {
      name: 'mark_levels',
      description: 'Draw the nearest levels above and below the price that the chart has turned at before, as found by read_chart.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t find levels yet: ' + v.r.why + '.');
        const have = Shapes.list(panel().id).filter((s) => s.kind === 'level'), tol = v.r.movement.atr * 0.25, drawn = [];
        for (const l of [...v.r.levels.above, ...v.r.levels.below]) {
          const at = round(l.price);
          if (have.some((s) => Math.abs(s.price - at) <= tol)) continue;                 // already marked
          add({ kind: 'level', price: at, text: 'turned ' + l.touches + '\u00d7', pen: 'yellow' }); drawn.push(price(at));
        }
        if (!drawn.length) return ok(v.r.levels.above.length + v.r.levels.below.length ? 'Those levels are already on the chart.' : 'The price is at the edge of what is loaded, so there are no earlier turning points either side to mark.', { drawn: [] });
        return ok('Marked ' + drawn.length + (drawn.length === 1 ? ' level' : ' levels') + ' the price has turned at: ' + drawn.join(', ') + '.' + n.note, { drawn });
      },
    },
    {
      name: 'draw_trend',
      description: 'Draw the trend line the chart reader found: under the lows of a rising chart, or over the highs of a falling one. Fails when the chart has no clean one.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t find a trend yet: ' + v.r.why + '.');
        const l = v.r.line;
        if (!l) return fail(v.r.trend.direction === 'sideways' ? 'This chart is moving sideways over its last ' + v.r.trend.window + ' candles, so there is no trend line to draw. I can mark the levels instead.' : 'The chart is heading ' + v.r.trend.direction + ', but no straight line through its turning points has held, so I have not drawn one.');
        add({ kind: 'line', t1: l.t1, p1: round(l.p1), t2: l.t2, p2: round(l.p2), text: l.kind === 'support' ? 'under the lows' : 'over the highs', extend: true, pen: 'yellow' });
        return ok('Drew the trend line ' + (l.kind === 'support' ? 'under the lows' : 'over the highs') + ', from ' + price(l.p1) + ' to ' + price(l.p2) + '.' + n.note);
      },
    },
    {
      name: 'mark_candle',
      description: 'Put an arrow on one candle with a short label: above its high, or below its low. Use it to point at a particular moment, such as a peak, a dip, a breakout or a big candle.',
      parameters: { type: 'object', properties: { time: { type: 'string', description: 'ISO 8601 UTC time of the candle, as given by read_chart or get_candles. Leave out for the latest candle.' }, side: { type: 'string', enum: ['high', 'low'], description: 'high (default): the arrow sits above the candle. low: it sits below.' }, label: { type: 'string' }, color: COLOR } },
      async run({ time, side, label, color } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const b = candleAt(when(time)), low = side === 'low', at = round(low ? b.low : b.high), dir = low ? 'up' : 'down';
        if (already((s) => s.kind === 'arrow' && s.t === b.time && s.dir === dir)) return ok('That candle is already marked.', { already: true });
        add({ kind: 'arrow', t: b.time, p: at, dir, text: clip(label, 40), pen: pen(color) });
        return ok('Marked the candle of ' + stamp(b.time) + ' at its ' + (low ? 'low' : 'high') + ', ' + price(at) + (label ? ' \u201c' + clip(label, 40) + '\u201d' : '') + '.' + offView(b.time) + n.note, { time: iso(b.time), price: at });
      },
    },
    {
      name: 'draw_box',
      description: 'Draw a rectangle around a stretch of the chart: between two times and two prices. Use it to mark out a pattern, a range or a consolidation.',
      parameters: { type: 'object', properties: { from_time: { type: 'string', description: 'ISO 8601 UTC.' }, to_time: { type: 'string', description: 'ISO 8601 UTC. Leave out for the latest candle.' }, low: { type: 'number' }, high: { type: 'number' }, label: { type: 'string' }, color: COLOR }, required: ['from_time', 'low', 'high'] },
      async run({ from_time, to_time, low, high, label, color } = {}) {
        if (!good(low) || !good(high) || low === high) return fail('A box needs two different prices above zero.');
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        let a = when(from_time), b = when(to_time);
        if (a === b) return fail('A box needs two different times.');
        if (a > b) [a, b] = [b, a];
        const lo = round(Math.min(low, high)), hi = round(Math.max(low, high));
        add({ kind: 'box', t1: a, t2: b, p1: lo, p2: hi, text: clip(label, 40), pen: pen(color) });
        return ok('Boxed ' + stamp(a) + ' to ' + stamp(b) + ', ' + price(lo) + ' to ' + price(hi) + distance((lo + hi) / 2) + '.' + n.note);
      },
    },
    {
      name: 'draw_pattern',
      description: 'Draw a chart pattern as an outline: straight lines through several points in order, each with an optional short label, and the pattern\u2019s name beside it. Use it for a head and shoulders (left shoulder, head, right shoulder, with the dips between), a double or triple top or bottom, an ABCD or zigzag of swings, a flag, a cup and handle and so on. Every point must be a real turning point from the chart: its exact time and price. For patterns made of two separate lines (a channel, wedge or triangle), call this once per line. closed fills the shape in.',
      parameters: { type: 'object', properties: { name: { type: 'string', description: 'The pattern\u2019s name, for example "double top".' }, points: { type: 'array', minItems: 2, maxItems: 12, items: { type: 'object', properties: { time: { type: 'string', description: 'ISO 8601 UTC.' }, price: { type: 'number' }, label: { type: 'string', description: 'A word or two, for example "head".' } }, required: ['time', 'price'] } }, closed: { type: 'boolean' }, color: COLOR }, required: ['name', 'points'] },
      async run({ name, points, closed, color } = {}) {
        const pts = (Array.isArray(points) ? points : []).filter((q) => q && good(q.price)).slice(0, 12);
        if (pts.length < 2) return fail('A pattern needs at least two points, each with a time and a price above zero.');
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const made = pts.map((q) => ({ t: candleAt(when(q.time)).time, p: round(q.price), text: clip(q.label, 24) }));
        if (new Set(made.map((q) => q.t)).size < 2) return fail('The points of a pattern have to be at different times.');
        add({ kind: 'path', pts: made, text: clip(name, 32), closed: !!closed, pen: pen(color) });
        const from = Math.min(...made.map((q) => q.t)), to = Math.max(...made.map((q) => q.t));
        return ok('Drew \u201c' + clip(name, 32) + '\u201d through ' + made.length + ' points, ' + stamp(from) + ' to ' + stamp(to) + '.' + offView(to) + n.note);
      },
    },
    {
      name: 'draw_vertical',
      description: 'Draw a vertical line at a moment in time, with an optional label. Use it to mark when something happened.',
      parameters: { type: 'object', properties: { time: { type: 'string', description: 'ISO 8601 UTC. Leave out for the latest candle.' }, label: { type: 'string' }, color: COLOR } },
      async run({ time, label, color } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const b = candleAt(when(time));
        add({ kind: 'vline', t: b.time, text: clip(label, 40), pen: pen(color) });
        return ok('Drew a vertical line at ' + stamp(b.time) + (label ? ' \u201c' + clip(label, 40) + '\u201d' : '') + '.' + offView(b.time) + n.note);
      },
    },
    {
      name: 'mark_swings',
      description: 'Put arrows on the chart\u2019s latest turning points: the recent swing highs and swing lows found by read_chart.',
      parameters: { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 6, description: 'How many highs and how many lows. Default 3.' } } },
      async run({ count } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t find turning points yet: ' + v.r.why + '.');
        const k = Math.min(6, Math.max(1, count | 0 || 3)); let made = 0;
        for (const [list, dir] of [[v.r.swings.highs.slice(-k), 'down'], [v.r.swings.lows.slice(-k), 'up']]) for (const p of list) {
          if (already((s) => s.kind === 'arrow' && s.t === p.time && s.dir === dir)) continue;
          add({ kind: 'arrow', t: p.time, p: round(p.price), dir, text: price(p.price), pen: 'yellow' }); made++;
        }
        return ok(made ? 'Marked ' + made + ' turning ' + (made === 1 ? 'point' : 'points') + ': the latest swing highs and lows.' + n.note : 'The latest turning points are already marked.', { marked: made });
      },
    },
    {
      name: 'draw_fibonacci',
      description: 'Draw Fibonacci retracement levels (0, 23.6, 38.2, 50, 61.8, 78.6 and 100 percent) between a low and a high. Leave both out to use the lowest low and highest high on the chart.',
      parameters: { type: 'object', properties: { low: { type: 'number' }, high: { type: 'number' } } },
      async run({ low, high } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t place those yet: ' + v.r.why + '.');
        const given = good(low) && good(high) && low !== high, g = v.r.range;
        const lo = given ? Math.min(low, high) : g.low, hi = given ? Math.max(low, high) : g.high, upMove = given ? true : g.highTime >= g.lowTime;
        let made = 0;
        for (const f of fib(lo, hi, upMove)) {
          const text = 'fib ' + (f.ratio * 100).toFixed(f.ratio === 0 || f.ratio === 1 || f.ratio === 0.5 ? 0 : 1) + '%', at = round(f.price);
          if (already((s) => s.kind === 'level' && s.text === text && s.price === at)) continue;
          add({ kind: 'level', price: at, text, pen: 'purple' }); made++;
        }
        if (!made) return ok('Those Fibonacci levels are already on the chart.', { drawn: 0 });
        return { ok: true, did: 'Drew Fibonacci levels between ' + price(lo) + ' and ' + price(hi) + ', measured ' + (upMove ? 'back down from the high' : 'back up from the low') + '.' + n.note,
          say: 'These are fixed fractions of that move. Traders watch them by convention. They are not a forecast.', data: { low: lo, high: hi, drawn: made } };
      },
    },
    {
      name: 'mark_day_levels',
      description: 'Draw levels for one calendar day\u2019s open, high, low or close: today or yesterday, in the user\u2019s own time zone. Needs candles shorter than a day that reach back that far.',
      parameters: { type: 'object', properties: { day: { type: 'string', enum: ['today', 'yesterday'] }, parts: { type: 'array', items: { type: 'string', enum: ['open', 'high', 'low', 'close'] }, description: 'Default: high and low.' } }, required: ['day'] },
      async run({ day, parts } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const p = panel(), ago = day === 'today' ? 0 : 1, name = ago ? 'yesterday' : 'today';
        if (p.tfObj().sec >= 86400) return fail('On the ' + p.tf + ' chart each candle is already a whole day or more. Switch to 1h or shorter and I can mark ' + name + '\u2019s levels.');
        const d = dayStats(p.bars, ago);
        if (!d) return fail(ago ? 'The candles on screen do not reach back to yesterday. A longer timeframe (15m or 1h) loads more history.' : 'There is no candle yet for today.');
        const want = (Array.isArray(parts) && parts.length ? parts : ['high', 'low']).filter((x, i, all) => ['open', 'high', 'low', 'close'].includes(x) && all.indexOf(x) === i), drawn = [];
        for (const part of want) {
          if (part === 'close' && !ago) continue;                                            // today has not closed
          const at = round(d[part]), text = name + ' ' + part;
          if (!already((s) => s.kind === 'level' && s.text === text && s.price === at)) add({ kind: 'level', price: at, text, pen: 'white' });
          drawn.push(part + ' ' + price(at));
        }
        if (!drawn.length) return fail('Today has not closed yet, so it has no close to mark.');
        return ok('Marked ' + name + '\u2019s ' + drawn.join(', ') + ' (from ' + d.candles + ' candles).' + n.note, d);
      },
    },
    ...markTools({ panel, look, nativeFirst, fail, add, already, price, round, stamp, offView, bus }),       // liquidity, breaks of structure, support and resistance, RSI: see marks.js
    {
      name: 'get_candles',
      description: 'Get more of the candles on screen than read_chart gives: up to 300 rows of time, open, high, low, close, volume, oldest first. Use it to find a particular move, pattern or time before marking it.',
      parameters: { type: 'object', properties: { count: { type: 'integer', minimum: 10, maximum: 300, description: 'Default 120.' }, end_time: { type: 'string', description: 'ISO 8601 UTC of the last candle wanted. Leave out for the latest.' } } },
      async run({ count, end_time } = {}) {
        const v = look(); if (v.error) return fail(v.error);
        const bars = panel().bars, k = Math.min(300, Math.max(10, count | 0 || 120));
        const end = end_time ? bars.indexOf(candleAt(when(end_time))) + 1 : bars.length, rows = bars.slice(Math.max(0, end - k), end);
        if (!rows.length) return fail('There are no candles loaded.');
        return { ok: true, did: 'Looked at ' + rows.length + ' candles, ' + stamp(rows[0].time) + ' to ' + stamp(rows[rows.length - 1].time) + '.', data: { market: v.s.market, timeframe: v.s.timeframe, columns: ['time', 'open', 'high', 'low', 'close', 'volume'], candles: rows.map((b) => [iso(b.time), b.open, b.high, b.low, b.close, +(+b.volume || 0).toPrecision(5)]) } };
      },
    },
    {
      name: 'clear_drawings',
      description: 'Remove drawings from the chart on screen: all of them, or only the most recent one.',
      parameters: { type: 'object', properties: { last_only: { type: 'boolean', description: 'true removes only the most recent drawing.' } } },
      async run({ last_only } = {}) {
        const id = panel().id, m = market.get(id), all = Shapes.list(id);
        if (!all.length) return ok('There are no drawings on ' + m.ticker + ' to remove.', { removed: 0 });
        if (last_only) { const s = all[all.length - 1]; Shapes.remove(id, s.n, bus); const w = Shapes.words(s, price); return ok('Removed the last drawing: ' + w.charAt(0).toLowerCase() + w.slice(1) + '.', { removed: 1 }); }
        Shapes.clear(id, bus);
        return ok('Cleared ' + all.length + (all.length === 1 ? ' drawing' : ' drawings') + ' from ' + m.ticker + '.', { removed: all.length });
      },
    },
    {
      name: 'get_quote',
      description: 'The latest price of a market and how fresh it is, without changing the chart.',
      parameters: { type: 'object', properties: { market: { type: 'string', description: 'Name or ticker. Leave out for the market on the chart.' } } },
      async run({ market: text } = {}) {
        const m = text ? find(text) : market.get(panel().id);
        if (!m) return fail('No market here matches \u201c' + clip(text, 40) + '\u201d.');
        const q = market.quote(m.id), tag = market.tag(m, q);
        if (!q || q.last == null) return fail(m.feed === 'tv' ? m.ticker + ' is chart-only here: there is no number feed for it, only TradingView\u2019s chart.' : 'There is no price for ' + m.ticker + ' right now (' + tag + '). It appears in the Markets list once its feed answers.');
        const words = m.ticker + ' is ' + fmt.price(q.last, m.dp) + (q.pct != null ? ', ' + fmt.pct(q.pct) + (m.feed === 'kraken' ? ' over 24 hours' : ' on the day') : '') + '. ' + freshness(m, tag, false);
        return { ok: true, did: '', say: words, data: { market: m.ticker, name: m.name, price: q.last, change_pct: q.pct == null ? null : +q.pct.toFixed(2), data_tag: tag, data_note: TAGS[tag] || '' } };
      },
    },
    {
      name: 'set_view',
      description: 'Switch workspace (trade: one chart with everything; grid: four charts; backtest: the rule tester) or switch the chart between the terminal\u2019s own candles (native) and TradingView\u2019s chart.',
      parameters: { type: 'object', properties: { workspace: { type: 'string', enum: ['trade', 'grid', 'backtest'] }, chart_source: { type: 'string', enum: ['native', 'tradingview'] } } },
      async run({ workspace, chart_source } = {}) {
        const did = [];
        if (workspace) { env.workspace(workspace === 'backtest' ? 'test' : workspace); did.push('Switched to the ' + (workspace === 'trade' ? 'Trade' : workspace === 'grid' ? 'Grid' : 'Backtest') + ' workspace.'); }
        if (chart_source) {
          const p = panel(), m = market.get(p.id);
          if (chart_source === 'native' && !market.can(m).candles) return fail(m.ticker + ' has no candle feed here, so it stays on TradingView\u2019s chart.');
          const wait = loaded(p); p.setSource(chart_source === 'native' ? 'native' : 'tv'); await wait;
          did.push('The chart is now ' + (chart_source === 'native' ? 'Native.' : 'TradingView\u2019s. I can\u2019t read or draw on that one.'));
        }
        return did.length ? ok(did.join(' ')) : fail('Say which workspace or chart source to switch to.');
      },
    },
    {
      name: 'set_alert',
      description: 'Set a price alert on a market: the terminal shows a message when its price reaches the level. Alerts are checked in this browser tab, so they only fire while the terminal is open.',
      parameters: { type: 'object', properties: { market: { type: 'string', description: 'Name or ticker. Leave out for the market on the chart.' }, price: { type: 'number', description: 'The level to watch for.' }, direction: { type: 'string', enum: ['above', 'below'], description: 'Fire when the price rises to the level (above) or falls to it (below). Leave out to go by where the price is now.' } }, required: ['price'] },
      async run({ market: text, price: level, direction } = {}) {
        const m = text ? find(text) : market.get(panel().id);
        level = +level;
        if (!m) return fail('No market here matches \u201c' + clip(text, 40) + '\u201d.');
        if (!good(level)) return fail('Say the price to watch for. For example: alert me when gold goes above 3650');
        if (m.feed === 'tv') return fail(m.ticker + ' is chart-only here, so there is no price to watch.');
        const q = await priced(m);
        if (!q || q.last == null) return fail('There is no price for ' + m.ticker + ' yet, so I can\u2019t tell which side of ' + fmt.price(level, m.dp) + ' it is on. Try again once it loads.');
        const op = direction === 'above' ? '>' : direction === 'below' ? '<' : level >= q.last ? '>' : '<';
        const problem = env.alerts.add(m.id, op, level);
        if (problem) return fail(problem);
        if (env.tab) env.tab('alerts');
        return ok('Alert set: ' + m.ticker + (op === '>' ? ' rising to ' : ' falling to ') + fmt.price(level, m.dp) + ' (now ' + fmt.price(q.last, m.dp) + '). It fires only while this page is open.',
          { market: m.ticker, level, direction: op === '>' ? 'above' : 'below', price_now: q.last, note: 'Alerts are checked in this browser tab and only fire while the terminal is open.' });
      },
    },
    {
      name: 'list_alerts',
      description: 'The price alerts that are set and still waiting to fire.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const rows = env.alerts.waiting().map((a) => { const m = market.get(a.id), q = market.quote(a.id); return { market: m ? m.ticker : a.id, direction: a.op === '>' ? 'above' : 'below', level: a.level, price_now: q && q.last != null ? q.last : null, dp: m ? m.dp : undefined }; });
        if (!rows.length) return { ok: true, did: '', say: 'No alerts are waiting. Set one like this: alert me when gold goes above 3650', data: { alerts: [] } };
        return { ok: true, did: '', say: rows.length + (rows.length === 1 ? ' alert is' : ' alerts are') + ' waiting:',
          lines: rows.map((r) => r.market + (r.direction === 'above' ? ' rising to ' : ' falling to ') + fmt.price(r.level, r.dp) + (r.price_now != null ? ' (now ' + fmt.price(r.price_now, r.dp) + ')' : '')),
          note: 'They fire only while this page is open.', data: { alerts: rows.map((r) => ({ market: r.market, direction: r.direction, level: r.level, price_now: r.price_now })) } };
      },
    },
    {
      name: 'clear_alerts',
      description: 'Remove price alerts: all of them, or only one market\u2019s.',
      parameters: { type: 'object', properties: { market: { type: 'string', description: 'Name or ticker. Leave out to remove every alert.' } } },
      async run({ market: text } = {}) {
        const m = text ? find(text) : null;
        if (text && !m) return fail('No market here matches \u201c' + clip(text, 40) + '\u201d.');
        const n = env.alerts.clear(m ? m.id : undefined);
        return ok(n ? 'Removed ' + n + (n === 1 ? ' alert' : ' alerts') + (m ? ' for ' + m.ticker : '') + '.' : 'There were no alerts' + (m ? ' for ' + m.ticker : '') + ' to remove.', { removed: n });
      },
    },
    {
      name: 'get_movers',
      description: 'The markets that have risen and fallen most since 00:00 UTC, from Kraken\u2019s dollar markets (crypto; thinly traded ones are left out).',
      parameters: { type: 'object', properties: {} },
      async run() {
        let res;
        try { res = await market.movers(); } catch (err) { return fail('The list of movers did not load: ' + err.message + '.'); }
        if (!res.count) return fail('No markets came back for the movers list.');
        const up = res.up.filter((r) => r.pct > 0).slice(0, 5), down = res.down.filter((r) => r.pct < 0).slice(0, 5);
        const word = (r) => r.base + ' ' + fmt.pct(r.pct), row = (r) => ({ market: r.base + 'USD', change_pct: +r.pct.toFixed(2), price: r.last });
        const note = 'Crypto on Kraken only. A big move on the day describes today: it says nothing about what comes next.';
        return { ok: true, did: '', say: 'Since 00:00 UTC, out of ' + res.count + ' Kraken dollar markets:',
          lines: [up.length ? 'Rising most: ' + up.map(word).join(', ') : 'Nothing is up on the day.', down.length ? 'Falling most: ' + down.map(word).join(', ') : 'Nothing is down on the day.'],
          note, data: { since: '00:00 UTC', markets_counted: res.count, rising: up.map(row), falling: down.map(row), note } };
      },
    },
    {
      name: 'read_timeframes',
      description: 'Read one market on several timeframes at once (direction, change, RSI, where the price sits against its averages) without changing the chart. Use it for "the bigger picture" or "check all timeframes".',
      parameters: { type: 'object', properties: { market: { type: 'string', description: 'Name or ticker. Leave out for the market on the chart.' }, timeframes: { type: 'array', maxItems: 5, items: { type: 'string', enum: TF_IDS }, description: 'Leave out for 15m, 1h, 4h and 1D.' } } },
      async run({ market: text, timeframes } = {}) {
        const m = text ? find(text) : market.get(panel().id);
        if (!m) return fail('No market here matches \u201c' + clip(text, 40) + '\u201d.');
        const can = market.can(m);
        if (!can.candles) return fail(m.ticker + ' is a chart-only market here: its chart is TradingView\u2019s own, and I can\u2019t see inside it. Pick a market with its own candles (anything not tagged CHART).');
        const asked = [...new Set(Array.isArray(timeframes) && timeframes.length ? timeframes.map(tfId).filter(Boolean) : ['15m', '1h', '4h', '1D'])];
        const want = asked.filter((t) => can.tfs.includes(t)).slice(0, 5), missing = asked.filter((t) => !can.tfs.includes(t));
        if (!want.length) return fail(m.ticker + ' has none of those timeframes here.');
        const rows = [];
        for (const tf of want) {
          try {
            const r = read((await market.candles(m.id, tf)).bars);
            if (!r.ok) { rows.push({ timeframe: tf, error: r.why }); continue; }
            const { ma20, ma50 } = r.trend, side = (v) => (v == null ? null : r.last >= v);
            rows.push({ timeframe: tf, direction: r.trend.direction, change_pct: +r.trend.changePct.toFixed(2), over_candles: r.trend.window, rsi: Math.round(r.momentum.rsi),
              vs_averages: side(ma50) == null ? (side(ma20) ? 'above its 20 average' : 'below its 20 average') : side(ma20) && side(ma50) ? 'above its 20 and 50 averages' : !side(ma20) && !side(ma50) ? 'below its 20 and 50 averages' : 'between its 20 and 50 averages',
              range_position_pct: Math.round(r.range.position) });
          } catch (err) { rows.push({ timeframe: tf, error: err.message }); }
        }
        const read_ = rows.filter((r) => !r.error);
        if (!read_.length) return fail('None of ' + m.ticker + '\u2019s timeframes loaded: ' + rows[0].error + '.');
        const lines = rows.map((r) => (r.error ? r.timeframe + ': did not load (' + r.error + ')' : r.timeframe + ': ' + r.direction + ', ' + fmt.pct(r.change_pct) + ' over its last ' + r.over_candles + ' candles, RSI ' + r.rsi + ', ' + r.vs_averages));
        const by = (d) => read_.filter((r) => r.direction === d).map((r) => r.timeframe), parts = ['up', 'down', 'sideways'].map((d) => (by(d).length ? d + ' on ' + by(d).join(', ') : '')).filter(Boolean);
        const sum = read_.length > 1 && parts.length === 1 ? 'All ' + read_.length + ' read ' + read_[0].direction + '.' : 'It reads ' + parts.join('; ') + '.';
        const tag = market.tag(m, market.quote(m.id));
        const note = 'Each line covers that timeframe\u2019s own recent candles, so the lines describe different stretches of time. ' + freshness(m, tag) + (missing.length ? ' No ' + missing.join(' or ') + ' candles for ' + m.ticker + ' here.' : '');
        return { ok: true, did: '', say: m.ticker + ' across ' + read_.length + (read_.length === 1 ? ' timeframe. ' : ' timeframes. ') + sum, lines, note, data: { market: m.ticker, timeframes: rows, summary: sum, note } };
      },
    },
    {
      name: 'compare_markets',
      description: 'Put two to four markets side by side in words: the latest price and the move on the day for each. It does not change the chart.',
      parameters: { type: 'object', properties: { markets: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'string', description: 'Name or ticker.' } } }, required: ['markets'] },
      async run({ markets } = {}) {
        const found = [], missed = [];
        for (const t of (Array.isArray(markets) ? markets : []).slice(0, 4)) { const m = find(t); if (!m) missed.push(clip(t, 30)); else if (!found.includes(m)) found.push(m); }
        if (found.length < 2) return fail((missed.length ? 'I could not find ' + missed.map((x) => '\u201c' + x + '\u201d').join(' or ') + '. ' : '') + 'Name two markets to compare. For example: compare gold and bitcoin');
        const rows = [];
        for (const m of found) { const q = await priced(m), tag = market.tag(m, q); rows.push({ m, q, tag, pct: q && q.pct != null ? q.pct : null }); }
        const lines = rows.map(({ m, q, tag, pct }) => (q && q.last != null
          ? m.ticker + ': ' + fmt.price(q.last, m.dp) + (pct != null ? ', ' + fmt.pct(pct) + (m.feed === 'kraken' ? ' over 24 hours' : ' on the day') : ', no change figure') + (tag === 'LIVE' ? '' : ' (' + tag + ')')
          : m.ticker + ': no price here' + (m.feed === 'tv' ? ', it is chart-only' : ' right now (' + tag + ')')));
        const moved = rows.filter((r) => r.pct != null).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
        const say = moved.length >= 2 ? moved[0].m.ticker + ' has moved the most of these (' + fmt.pct(moved[0].pct) + ').' : 'Side by side:';
        const mixed = new Set(moved.map((r) => r.m.feed === 'kraken')).size > 1;
        const note = (mixed ? 'Kraken markets show their change over 24 hours and the others their change on the day, so the figures are not measured over the same stretch. ' : '') + 'Tags in brackets say how fresh a price is.' + (missed.length ? ' No market matched ' + missed.map((x) => '\u201c' + x + '\u201d').join(', ') + '.' : '');
        return { ok: true, did: '', say, lines, note, data: { markets: rows.map(({ m, q, tag, pct }) => ({ market: m.ticker, name: m.name, price: q && q.last != null ? q.last : null, change_pct: pct == null ? null : +pct.toFixed(2), change_over: m.feed === 'kraken' ? '24 hours' : 'the day', data_tag: tag })), note } };
      },
    },
    {
      name: 'run_backtest',
      description: 'Replay a set of trading rules over the finished candles on the chart and report what they would have done: number of trades, share of winners, result against simply holding, and the deepest fall. It opens the Backtest workspace. A test of the past, never a forecast.',
      parameters: { type: 'object', properties: { rules: { type: 'string', enum: STRATEGIES.map((x) => x.id), description: STRATEGIES.map((x) => x.id + ' = ' + x.name).join('; ') + '. Leave out to keep the rules already chosen in the Backtest panel.' }, market: { type: 'string', description: 'Name or ticker. Leave out for the market on the chart.' }, timeframe: { type: 'string', enum: TF_IDS } } },
      async run({ rules, market: text, timeframe } = {}) {
        const strat = rules ? STRATEGIES.find((x) => x.id === String(rules).toLowerCase() || x.name.toLowerCase() === String(rules).toLowerCase()) : null;
        if (rules && !strat) return fail('There is no rule set called \u201c' + clip(rules, 30) + '\u201d. Choose from: ' + STRATEGIES.map((x) => x.name).join(', ') + '.');
        const tf = tfId(timeframe), was = panel(), target = text ? find(text) : market.get(was.id);
        if (!target) return fail('No market here matches \u201c' + clip(text, 40) + '\u201d.');
        if (!market.can(target).candles) return fail(target.ticker + ' is a chart-only market here, so there are no candles of its own to test. Name one that has them, for example: backtest rsi swing on bitcoin 1h');
        env.workspace('test');                                   // the test runs on the main chart
        const p = panel();
        if (target.id !== p.id || (tf && tf !== p.tf)) { const wait = loaded(p); env.pick(target.id, tf || (target.id !== p.id && was !== p ? was.tf : undefined)); await wait; }
        const first = await nativeFirst();
        if (first.error) return fail(first.error.replace('draw on it', 'test it').replace('to draw on', 'to test'));
        // "run a backtest" with no rules named keeps the panel's choice, unless that one cannot run on this timeframe (Hour breakout needs candles under an hour)
        const res = env.backtest.test(strat ? strat.id : env.backtest.strat.needs(panel().tfObj().sec) ? 'cross' : undefined);
        if (res.error) return fail(res.error);
        const st = res.stats, days = (st.to - st.from) / 86400, span = days >= 2 ? Math.round(days) + ' days' : Math.round(days * 24) + ' hours';
        const head = res.rules + ' on ' + res.market + ' ' + res.timeframe + ', ' + st.candles + ' finished candles (' + span + ')';
        const say = st.trades
          ? head + ': ' + st.trades + (st.trades === 1 ? ' trade, ' : ' trades, ') + Math.round(st.winRate) + '% of them winners. Result ' + fmt.pct(st.net) + ' after costs, against ' + fmt.pct(st.hold) + ' for simply buying and holding. Deepest fall along the way: ' + st.drawdown.toFixed(1) + '%.'
          : head + ': these rules made no trades.';
        const note = 'That is what the rules did on past candles, with the costs set in the Backtest panel. ' + (st.trades && st.trades < 30 ? st.trades + ' trades is too few to prove anything. ' : '') + 'It says nothing about what comes next, and it is not advice. The panel shows every trade and how nearby settings compare.';
        return { ok: true, did: 'Ran the backtest.', say, note, data: { rules: res.rules, market: res.market, timeframe: res.timeframe, candles: st.candles, span, trades: st.trades, win_rate_pct: st.winRate == null ? null : Math.round(st.winRate), result_pct: +st.net.toFixed(2), buy_and_hold_pct: st.hold == null ? null : +st.hold.toFixed(2), deepest_fall_pct: +st.drawdown.toFixed(2), cost_per_side_pct: res.cost, side: res.side, note } };
      },
    },
    {
      name: 'get_sessions',
      description: 'Which trading sessions are open right now (Sydney, Tokyo, London and New York for currencies; the London and New York share markets) and when each next opens or closes. Standard weekday hours: holidays are not known.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const now = Date.now(), rows = sessionsNow(new Date(now)), span = (ms) => fmt.span((ms - now) / 1000).replace(/ \d+s$/, '');
        const open = rows.filter((r) => r.open), shut = rows.filter((r) => !r.open);
        const note = 'Standard weekday hours, with no holidays taken into account: around Christmas and other holidays many of these close or shut early. Crypto trades around the clock.';
        return { ok: true, did: '', say: open.length ? open.length + ' of ' + rows.length + ' are open by the clock:' : 'None of them is open by the clock right now.',
          lines: [open.length ? 'Open: ' + open.map((r) => r.name + (r.flipAt ? ' (closes in ' + span(r.flipAt) + ')' : '')).join(', ') : null, shut.length ? 'Closed: ' + shut.map((r) => r.name + (r.flipAt ? ' (opens in ' + span(r.flipAt) + ')' : '')).join(', ') : null].filter(Boolean),
          note, data: { sessions: rows.map((r) => ({ name: r.name, open: r.open, local_time: r.clock, changes_in: r.flipAt ? span(r.flipAt) : null })), note } };
      },
    },
    {
      name: 'set_overlay',
      description: 'Show or hide the chart\u2019s own overlays: the 20 and 50 candle moving averages, the lines marking the high and low of this hour and the hour before, and the RSI(14) panel under the chart.',
      parameters: { type: 'object', properties: { averages: { type: 'boolean' }, hour_lines: { type: 'boolean' }, rsi: { type: 'boolean', description: 'The RSI(14) panel under the chart, with its 70 and 30 lines.' } } },
      async run({ averages, hour_lines, rsi } = {}) {
        if (averages == null && hour_lines == null && rsi == null) return fail('Say what to show or hide: the averages, the hour lines or the RSI panel.');
        const p = panel();
        if (p.compact) return fail('The small charts in the Grid do not carry these. Open the market in the Trade view first.');
        if (rsi && p.source() !== 'native') { const first = await nativeFirst(); if (first.error) return fail(first.error.replace('so I can\u2019t draw on it', 'so the RSI panel cannot show under it').replace('to draw on it', 'to show RSI')); }
        p.overlay({ ma: averages, hl: hour_lines, rsi });
        return ok([averages == null ? '' : (averages ? 'Showing' : 'Hid') + ' the 20 and 50 candle averages.', hour_lines == null ? '' : (hour_lines ? 'Showing' : 'Hid') + ' the hour high and low lines.', rsi == null ? '' : rsi ? 'Showing the RSI(14) panel under the chart, with lines at 70 and 30.' : 'Hid the RSI panel.'].filter(Boolean).join(' '));
      },
    },
    {
      name: 'set_theme',
      description: 'Change the terminal\u2019s look. Leave the name out to switch to the next one.',
      parameters: { type: 'object', properties: { name: { type: 'string', enum: THEMES.map((t) => t.id) } } },
      async run({ name } = {}) {
        const problem = env.theme(name || undefined);
        if (problem) return fail(problem);
        return ok('Changed the look to ' + (THEMES.find((t) => t.id === theme()) || {}).name + '.', { theme: theme() });
      },
    },
  ];

  const byName = new Map(list.map((t) => [t.name, t]));
  return {
    list, state, look, bars: () => panel().bars,
    /** What a model is shown before it answers: the reading of the chart on screen, its latest candles, and what is drawn on it. */
    context() {
      const v = look(), p = panel();
      if (v.error) return 'The chart cannot be read right now: ' + v.error;
      if (!v.r.ok) return 'The chart cannot be read yet: ' + v.r.why + '.';
      return ['READING OF THE CHART ON SCREEN (the same facts read_chart returns)', JSON.stringify(facts(v.r, dp())),
        'ITS LATEST ' + Math.min(60, p.bars.length) + ' CANDLES, oldest first, as [time UTC, open, high, low, close]', JSON.stringify(p.bars.slice(-60).map((b) => [iso(b.time), b.open, b.high, b.low, b.close])),
        'ITS TURNING POINTS, oldest first, alternating high and low, as [time UTC, kind, price]. Patterns are read from these.', JSON.stringify(zigzag(p.bars, p.bars.length >= 200 ? 4 : 3).slice(-18).map((q) => [iso(q.time), q.kind, round(q.price)])),
        'DRAWN ON IT NOW: ' + (Shapes.list(p.id).map((s) => Shapes.words(s, price)).join('; ') || 'nothing'),
        'Times are UTC. The user\u2019s own clock is ' + new Date().toString().slice(0, 33) + '.'].join('\n');
    },
    /** Run a tool by name. Never throws: a failure comes back as { ok: false, error }. */
    async run(name, args) {
      const t = byName.get(name);
      if (!t) return fail('There is no tool called ' + name + '.');
      try { return await t.run(args && typeof args === 'object' ? args : {}); } catch (err) { console.error(err); return fail('That did not work: ' + err.message + '.'); }
    },
  };
}

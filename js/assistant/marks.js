/* ==========================================================================
   The structure marks: four of the assistant's tools, kept in their own file.

     mark_liquidity            swing highs and lows not yet traded through, and sweeps
     mark_structure            breaks of structure (BOS) and changes of character (CHoCH)
     mark_support_resistance   prices the chart has turned at, above and below
     mark_rsi                  stretches above 70 or below 30, and divergence

   Each one measures from the candles on screen (the arithmetic is in read.js,
   with hand-worked checks in tests/read.test.mjs) and draws what it finds. They
   describe what the price has done. None of them forecasts, and liquidity is
   inferred from untouched highs and lows: no real orders are seen.

   Levels that one of these draws are tagged with the mark that owns them, so
   asking again after the market has moved redraws them instead of piling up.
   Every label carries the timeframe it was read from, because drawings stay
   with a market when its timeframe changes.

   markTools(kit) returns the four tools. kit is handed over by tools.js:
   { panel, look, nativeFirst, fail, add, already, price, round, stamp, offView, bus }
   ========================================================================== */
import { Shapes } from '../ui/drawings.js';
import { iso, atr, structure, liquidity, rsiMarks } from './read.js';

const clip = (s, n = 60) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

export function markTools(kit) {
  const { panel, look, nativeFirst, fail, add, already, price, round, stamp, offView, bus } = kit;

  /** The size of a typical finished candle. The candle still forming is left out, so a tolerance built on this does not shift with every tick. */
  function steadyAtr() { const b = panel().bars, a = atr(b, 14); return a[a.length - 2] || a[a.length - 1] || 0; }
  /**
   * Levels one of the automatic marks keeps up to date. want: [{ price, text, pen }]; tag names the mark that owns them.
   * Its earlier levels that are no longer wanted come off, and wanted ones that are not there yet go on, so asking again
   * after the market has moved redraws the mark instead of piling new lines on old ones. Returns { added, removed }.
   */
  function refresh(tag, want) {
    const id = panel().id, mine = Shapes.list(id).filter((s) => s.kind === 'level' && s.auto === tag); let added = 0, removed = 0;
    for (const s of mine) if (!want.some((w) => w.price === s.price && w.text === s.text)) { Shapes.remove(id, s.n, bus); removed++; }
    for (const w of want) if (!mine.some((s) => s.price === w.price && s.text === w.text)) { add({ kind: 'level', price: w.price, text: w.text, pen: w.pen, auto: tag }); added++; }
    return { added, removed };
  }
  const moved = (k) => (k ? ' Took ' + k + (k === 1 ? ' earlier one' : ' earlier ones') + ' off, as ' + (k === 1 ? 'it no longer fits' : 'they no longer fit') + ' what is on the chart.' : '');
  /** An arrow on a candle for one of the automatic marks. Where one is already there, the two labels share it, so marks never sit on top of each other. Returns true when the chart changed. */
  function arrowAt(t, p, dir, text, colour) {
    const id = panel().id, there = Shapes.list(id).find((s) => s.kind === 'arrow' && s.t === t && s.dir === dir);
    if (!there) { add({ kind: 'arrow', t, p, dir, text, pen: colour }); return true; }
    if (String(there.text || '').split(' \u00b7 ').includes(text)) return false;
    Shapes.remove(id, there.n, bus);
    add({ kind: 'arrow', t, p: there.p, dir, text: clip((there.text ? there.text + ' \u00b7 ' : '') + text, 44), pen: there.pen, by: there.by });
    return true;
  }

  return [
    {
      name: 'mark_liquidity',
      description: 'Mark liquidity on the chart, in the chart trader\u2019s sense: swing highs above the price and swing lows below it that no later candle has traded through (where stop orders tend to collect), with equal highs and equal lows counted together, plus the latest candles that wicked through a swing and closed back (sweeps). Worked out from the candles: the terminal cannot see real orders.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t find liquidity yet: ' + v.r.why + '.');
        const p = panel(), bars = p.bars, k = bars.length >= 200 ? 4 : 3, q = liquidity(bars, k, 0.2 * steadyAtr());
        const above = q.above.slice(0, 3), below = q.below.slice(0, 3), sweeps = [];
        for (const x of q.sweeps.filter((y) => y.index >= bars.length - 80)) {                    // one sweep per candle and side, however many swings its wick went through
          const same = sweeps.find((y) => y.index === x.index && y.side === x.side);
          if (same) same.prices.push(x.price); else sweeps.push({ ...x, prices: [x.price] });
        }
        sweeps.splice(0, Math.max(0, sweeps.length - 2));
        // above or below is plain from where the line sits. The timeframe is in the label because drawings stay with the market when the timeframe changes.
        const word = (x, up) => 'liquidity ' + p.tf + (x.touches >= 2 ? ', equal ' + (up ? 'highs' : 'lows') + ' \u00d7' + x.touches : '');
        const lines = [], lv = refresh('liquidity', [...above.map((x) => ({ price: round(x.price), text: word(x, true), pen: 'blue' })), ...below.map((x) => ({ price: round(x.price), text: word(x, false), pen: 'blue' }))]);
        let swept = 0;
        for (const [list, up] of [[above, true], [below, false]]) {
          lines.push(list.length ? (up ? 'Above: ' : 'Below: ') + list.map((x) => price(x.price) + (x.touches >= 2 ? ' (equal ' + (up ? 'highs' : 'lows') + ', ' + x.touches + ' of them)' : '')).join(', ')
            : up ? 'Above: none. Every swing high on this chart has been traded through.' : 'Below: none. Every swing low on this chart has been traded through.');
        }
        for (const x of sweeps) {
          const dir = x.side === 'high' ? 'down' : 'up';
          if (arrowAt(x.time, round(x.side === 'high' ? bars[x.index].high : bars[x.index].low), dir, 'swept ' + x.side + 's', 'blue')) swept++;
          const many = x.prices.length > 1, at = x.prices.sort((a, b) => a - b).map(price).join(' and ');
          lines.push('Sweep on ' + stamp(x.time) + ': a wick went ' + (x.side === 'high' ? 'above the swing high' : 'below the swing low') + (many ? 's' : '') + ' of ' + at + ' and the candle closed back ' + (x.side === 'high' ? 'under' : 'over') + (many ? ' them.' : ' it.'));
        }
        const note = 'Liquidity here means highs and lows the price has not traded back through, where stop orders tend to collect. It is worked out from the candles: I can\u2019t see real orders. It shows where they would be, not where the price will go.';
        const count = above.length + below.length;
        const fresh = [lv.added ? lv.added + (lv.added === 1 ? ' liquidity level' : ' liquidity levels') : '', swept ? swept + (swept === 1 ? ' sweep' : ' sweeps') : ''].filter(Boolean).join(' and ');     // only what this request put on the chart
        return { ok: true, did: (fresh ? 'Marked ' + fresh + ' on ' + v.s.market + ' ' + v.s.timeframe + '.' : count + sweeps.length ? 'The liquidity levels are already on the chart.' : 'There is no untouched swing high or low on this chart to mark.') + moved(lv.removed) + (fresh ? n.note : ''),
          lines, note, data: { market: v.s.market, timeframe: v.s.timeframe, last_price: round(v.r.last), untouched_highs_above: above.map((x) => ({ price: round(x.price), equal_highs: x.touches })), untouched_lows_below: below.map((x) => ({ price: round(x.price), equal_lows: x.touches })), recent_sweeps: sweeps.map((x) => ({ side: x.side, swing_prices: x.prices.map(round), time: iso(x.time) })), note } };
      },
    },
    {
      name: 'mark_structure',
      description: 'Mark breaks of structure on the chart: each time a candle closed beyond the latest swing high or swing low. A break the same way as the one before is labelled BOS (break of structure); the first break the other way is labelled CHoCH (change of character). Returns the breaks, which way the structure reads now, and the swing levels still unbroken.',
      parameters: { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 6, description: 'How many of the latest breaks to mark. Default 3.' } } },
      async run({ count } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t read the structure yet: ' + v.r.why + '.');
        const bars = panel().bars, k = bars.length >= 200 ? 4 : 3, st = structure(bars, k);
        const want = Math.min(6, Math.max(1, count | 0 || 3)), latest = st.events.slice(-want);
        const next = [st.high ? 'a close above ' + price(st.high.price) + ' (the swing high of ' + stamp(st.high.time) + ') would be a break up' : '', st.low ? 'a close below ' + price(st.low.price) + ' (the swing low of ' + stamp(st.low.time) + ') would be a break down' : ''].filter(Boolean);
        const note = 'A break of structure is a candle closing beyond the latest swing high or low; a wick through does not count. BOS carries on the direction of the break before it, and CHoCH (change of character) is the first break the other way. It records what the price has done, not what it does next.';
        if (!latest.length) return { ok: true, did: 'No candle on this chart has closed beyond a swing high or low yet, so there is no break of structure to mark.', lines: next.length ? ['As it stands, ' + next.join(', and ') + '.'] : [], note, data: { breaks: [], structure_reads: null, note } };
        let made = 0;
        const name = (e) => (e.kind === 'choch' ? 'CHoCH ' : 'BOS ') + e.dir, tfNow = panel().tf;
        for (const e of latest) {
          const at = round(e.price);
          if (already((s) => s.kind === 'line' && s.t1 === e.pivotTime && s.t2 === e.time && s.p1 === at)) continue;
          add({ kind: 'line', t1: e.pivotTime, p1: at, t2: e.time, p2: at, text: name(e) + ' ' + tfNow, extend: false, pen: e.dir === 'up' ? 'green' : 'red' }); made++;
        }
        const lines = latest.map((e) => name(e) + ': ' + stamp(e.time) + ' closed ' + (e.dir === 'up' ? 'above the swing high' : 'below the swing low') + ' of ' + price(e.price) + ' (set ' + stamp(e.pivotTime) + ').');
        const last = latest[latest.length - 1];
        const say = 'The structure reads ' + st.trend + ': the latest break was ' + (last.kind === 'choch' ? 'a change of character ' : 'a break of structure ') + last.dir + ' on ' + stamp(last.time) + '.' + (next.length ? ' From here, ' + next.join(', and ') + '.' : '');
        return { ok: true, did: made ? 'Marked ' + made + (made === 1 ? ' break' : ' breaks') + ' of structure on ' + v.s.market + ' ' + v.s.timeframe + '.' + offView(latest[0].pivotTime).replace('It is', latest.length > 1 ? 'The oldest is' : 'It is') + n.note : 'Those breaks of structure are already on the chart.', say, lines, note,
          data: { market: v.s.market, timeframe: v.s.timeframe, structure_reads: st.trend, breaks: latest.map((e) => ({ kind: e.kind === 'choch' ? 'change of character' : 'break of structure', direction: e.dir, level: round(e.price), swing_set_at: iso(e.pivotTime), closed_beyond_at: iso(e.time) })), unbroken_swing_high: st.high ? { price: round(st.high.price), time: iso(st.high.time) } : null, unbroken_swing_low: st.low ? { price: round(st.low.price), time: iso(st.low.time) } : null, breaks_on_chart_in_all: st.events.length, note } };
      },
    },
    {
      name: 'mark_support_resistance',
      description: 'Mark resistance (prices above the last price where the chart has turned before, in red), support (the same below it, in green), or both: up to three a side, nearest first, each labelled with how many times the chart turned there.',
      parameters: { type: 'object', properties: { side: { type: 'string', enum: ['resistance', 'support', 'both'], description: 'Default both.' } } },
      async run({ side } = {}) {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t find those levels yet: ' + v.r.why + '.');
        const which = side === 'resistance' || side === 'support' ? [side] : ['resistance', 'support'], id = panel().id, tol = steadyAtr() * 0.25, lines = []; let made = 0, found = 0, gone = 0;
        for (const w of which) {
          const list = v.r.levels[w], want = list.map((l) => ({ price: round(l.price), text: w + ' ' + panel().tf + ' (turned ' + l.touches + '\u00d7)', pen: w === 'resistance' ? 'red' : 'green' }));
          found += list.length;
          // the plain yellow level from "mark the levels" at the same price gives way to the named one
          for (const s of Shapes.list(id)) if (s.kind === 'level' && !s.auto && s.by !== 'you' && /^turned \d+\u00d7$/.test(s.text || '') && want.some((x) => Math.abs(x.price - s.price) <= tol)) Shapes.remove(id, s.n, bus);
          const done = refresh(w, want); made += done.added; gone += done.removed;
          lines.push(list.length ? (w === 'resistance' ? 'Resistance: ' : 'Support: ') + list.map((l) => price(l.price) + ' (turned there ' + (l.touches === 1 ? 'once' : l.touches === 2 ? 'twice' : l.touches + ' times') + ')').join(', ')
            : w === 'resistance' ? 'Resistance: none. The price is at the top of what is loaded, so nothing above it has turned the chart before.' : 'Support: none. The price is at the bottom of what is loaded, so nothing below it has turned the chart before.');
        }
        const what = which.length === 2 ? 'support and resistance' : which[0], note = 'Resistance is above the price and support below it: prices where this chart has turned before. They are a record of the past, not a promise.';
        return { ok: true, did: made ? 'Marked ' + made + ' ' + what + (made === 1 ? ' level' : ' levels') + ' on ' + v.s.market + ' ' + v.s.timeframe + '.' + moved(gone) + n.note : found ? 'Those ' + what + ' levels are already on the chart.' + moved(gone) : 'There is no ' + what + ' to mark on this chart.' + moved(gone),
          lines, note, data: { market: v.s.market, timeframe: v.s.timeframe, last_price: round(v.r.last), ...Object.fromEntries(which.map((w) => [w, v.r.levels[w].map((l) => ({ price: round(l.price), times_turned_there: l.touches }))])), note } };
      },
    },
    {
      name: 'mark_rsi',
      description: 'Mark what RSI(14) has done on the chart: an arrow on each recent stretch it spent above 70 or below 30 (at its most extreme candle), and a line across the latest divergence if there is one (a higher high in price on a lower RSI, or a lower low on a higher RSI). It also opens the RSI panel under the chart.',
      parameters: { type: 'object', properties: {} },
      async run() {
        const n = await nativeFirst(); if (n.error) return fail(n.error);
        const v = look(); if (v.error) return fail(v.error);
        if (!v.r.ok) return fail('I can\u2019t read RSI yet: ' + v.r.why + '.');
        const p = panel(), bars = p.bars, k = bars.length >= 200 ? 4 : 3, m = rsiMarks(bars, 14, k);
        const shown = !p.compact; if (shown) p.overlay({ rsi: true });
        const bands = m.bands.slice(-4), lines = []; let made = 0;
        for (const b of bands) {
          const top = b.kind === 'top', dir = top ? 'down' : 'up', text = 'RSI ' + Math.round(b.rsi) + ' ' + p.tf;
          for (const s of Shapes.list(p.id)) if (s.kind === 'arrow' && s.dir === dir && /^RSI \d+ /.test(s.text || '') && String(s.text).endsWith(' ' + p.tf) && s.t >= b.fromTime && s.t <= b.toTime && (s.t !== b.time || s.text !== text)) Shapes.remove(p.id, s.n, bus);      // this stretch's earlier extreme
          if (arrowAt(b.time, round(top ? bars[b.index].high : bars[b.index].low), dir, text, 'purple')) made++;
          const len = b.toIndex - b.fromIndex + 1;
          lines.push((top ? 'Above 70' : 'Below 30') + ' for ' + len + (len === 1 ? ' candle' : ' candles') + ' from ' + stamp(b.fromTime) + (b.open ? ', and still there' : '') + ': ' + (top ? 'peaked' : 'bottomed') + ' at ' + Math.round(b.rsi) + ' on ' + stamp(b.time) + '.');
        }
        for (const d of m.divergences) {
          const highs = d.kind === 'highs', a = round(d.a.price), b = round(d.b.price);
          if (!already((s) => s.kind === 'line' && s.t1 === d.a.time && s.t2 === d.b.time && /^RSI divergence/.test(s.text || ''))) { add({ kind: 'line', t1: d.a.time, p1: a, t2: d.b.time, p2: b, text: 'RSI divergence ' + p.tf, extend: false, pen: 'purple' }); made++; }
          lines.push('Divergence: the price made a ' + (highs ? 'higher high' : 'lower low') + ' (' + price(d.a.price) + ' on ' + stamp(d.a.time) + ', then ' + price(d.b.price) + ' on ' + stamp(d.b.time) + ') while RSI made a ' + (highs ? 'lower high' : 'higher low') + ' (' + Math.round(d.a.rsi) + ', then ' + Math.round(d.b.rsi) + ').');
        }
        const now = Math.round(m.now), where = now >= 70 ? 'in the top band' : now <= 30 ? 'in the bottom band' : now >= 55 ? 'in the upper half' : now <= 45 ? 'in the lower half' : 'about the middle';
        const say = 'RSI(14) on ' + v.s.market + ' ' + v.s.timeframe + ' is ' + now + ' now, ' + where + '.' + (lines.length ? '' : ' It has not been above 70 or below 30 on this chart, and there is no divergence between its latest swings.');
        const note = 'RSI weighs recent gains against recent losses on a scale of 0 to 100. A stretch above 70 or below 30, or a divergence, describes the candles so far. It is not a signal to buy or sell.' + (shown ? '' : ' The RSI panel itself shows in the Trade view, not on the small Grid charts.');
        return { ok: true, did: (made ? 'Marked ' + made + (made === 1 ? ' RSI point' : ' RSI points') + ' on the chart' : lines.length ? 'The RSI marks are already on the chart' : 'Nothing to mark on the chart') + (shown ? ', and the RSI panel is showing under it.' : '.') + n.note, say, lines, note,
          data: { market: v.s.market, timeframe: v.s.timeframe, rsi_14_now: now, stretches_above_70_or_below_30: bands.map((b) => ({ band: b.kind === 'top' ? 'above 70' : 'below 30', from: iso(b.fromTime), to: iso(b.toTime), still_running: b.open, most_extreme: Math.round(b.rsi), at: iso(b.time) })), divergences: m.divergences.map((d) => ({ price: d.kind === 'highs' ? 'higher high' : 'lower low', rsi: d.kind === 'highs' ? 'lower high' : 'higher low', first: { time: iso(d.a.time), price: round(d.a.price), rsi: Math.round(d.a.rsi) }, second: { time: iso(d.b.time), price: round(d.b.price), rsi: Math.round(d.b.rsi) } })), note } };
      },
    },
  ];
}

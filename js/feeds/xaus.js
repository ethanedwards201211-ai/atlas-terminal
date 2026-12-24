/* ==========================================================================
   xaus.com free API, reached through the local server (which keeps a copy and
   spaces the calls out, as xaus.com asks). The web edition has no server, so
   direct.js does the same job inside the page.

     spot      gold and silver spot plus a currency table, every 30 seconds
     chart     candles for gold, silver, platinum, palladium, oil, S&P 500,
               Nasdaq and the dollar index (how delayed is not stated)
     history   gold's daily spot closes, for the change since yesterday

   These are indicative mid-market prices, not quotes you can deal on.
   ========================================================================== */
import { api } from './direct.js';

const bar = (p) => ({ time: p.t, open: p.o, high: p.h, low: p.l, close: p.c, volume: p.v || 0 });
/** Round-the-clock markets pause and start a new session around 22:00 UTC, so shift two hours before taking the date. */
const tradingDay = (t) => Math.floor((t + 7200) / 86400);

export class Xaus {
  /** { gold, silver, rates: {EUR: 0.93, ...}, asOf (ms), stale } */
  async spot() {
    const { data, stale } = await api('/api/xaus/spot');
    const state = data.data_state || {};
    return {
      gold: data.spot_usd_oz, silver: data.silver_usd_oz, rates: data.fx_rates || null,
      asOf: Date.parse(state.as_of || data.updated_at) || Date.now(),
      stale: stale || data.stale === true || state.status === 'stale' || state.status === 'unavailable',
    };
  }

  /** Candles. Returns { bars, label, asOf }. */
  async chart(symbol, interval, range) {
    const { data } = await api('/api/xaus/chart?symbol=' + symbol + '&interval=' + interval + '&range=' + range, 30000);
    const bars = (data.points || []).filter((p) => p.c != null && p.o != null).map(bar);
    bars.sort((a, b) => a.time - b.time);
    return { bars: bars.filter((b, i) => !i || b.time !== bars[i - 1].time), label: data.label || symbol, asOf: Date.parse((data.data_state || {}).as_of || data.updated_at) || Date.now() };
  }

  /** A quote built from 15-minute candles: last price, the previous session's last price, today's range, and a sparkline. */
  async quote(symbol) {
    const { bars, label, asOf } = await this.chart(symbol, '15m', '5d');
    if (!bars.length) throw new Error('No data');
    const last = bars[bars.length - 1], today = tradingDay(last.time);
    const todays = bars.filter((b) => tradingDay(b.time) === today), before = bars.filter((b) => tradingDay(b.time) < today);
    const prev = before.length ? before[before.length - 1].close : null;
    const step = Math.max(1, Math.floor(bars.length / 48));
    return {
      last: last.close, prev, open: todays[0].open,
      high: Math.max(...todays.map((b) => b.high)), low: Math.min(...todays.map((b) => b.low)),
      ts: (last.time + 900) * 1000, asOf, label,
      spark: bars.filter((b, i) => i % step === 0 || i === bars.length - 1).map((b) => b.close),
    };
  }

  /** Gold spot sampled every 5 minutes over the last 48 hours: [{ t (seconds), p }]. */
  async intraday() {
    const { data } = await api('/api/xaus/intraday', 30000);
    const secs = (t) => (typeof t === 'number' ? (t > 1e12 ? t / 1000 : t) : Date.parse(t) / 1000);
    return (data.points || []).filter((p) => p.p != null).map((p) => ({ t: Math.floor(secs(p.t)), p: p.p })).filter((p) => isFinite(p.t)).sort((x, y) => x.t - y.t);
  }

  /** Gold's own daily closes: { prev, high52, low52, bars } where prev is yesterday's close. */
  async goldHistory() {
    const { data } = await api('/api/xaus/history', 30000);
    const pts = data.points || [];
    const bars = pts.map((p, i) => ({ time: Math.floor(Date.parse(p.d + 'T00:00:00Z') / 1000), open: i ? pts[i - 1].c : p.c, high: Math.max(p.h == null ? p.c : p.h, p.c), low: Math.min(p.l == null ? p.c : p.l, p.c), close: p.c, volume: 0 }));
    return { prev: pts.length > 1 ? pts[pts.length - 2].c : null, high52: data.high_52w, low52: data.low_52w, bars };
  }
}

/** Fold bars into bigger ones: 1 h bars into 4 h, for example. Groups are aligned to the clock; shift moves the start (345600 = weeks from Monday). */
export function regroup(bars, seconds, shift = 0) {
  const out = [];
  for (const b of bars) {
    const t = Math.floor((b.time - shift) / seconds) * seconds + shift, cur = out[out.length - 1];
    if (cur && cur.time === t) { cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; cur.volume += b.volume; }
    else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
  }
  return out;
}

/** Turn spot samples into candles. A candle opens where the one before closed, so there are no gaps to misread. */
export function sampleBars(points, seconds) {
  const out = [];
  for (const { t, p } of points) {
    const time = Math.floor(t / seconds) * seconds, cur = out[out.length - 1];
    if (cur && cur.time === time) { cur.high = Math.max(cur.high, p); cur.low = Math.min(cur.low, p); cur.close = p; }
    else { const open = cur ? cur.close : p; out.push({ time, open, high: Math.max(open, p), low: Math.min(open, p), close: p, volume: 0 }); }
  }
  return out;
}

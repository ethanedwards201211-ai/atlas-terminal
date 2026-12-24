/* ==========================================================================
   Where the feed requests go.

   On your own computer the page asks the terminal's local server
   (/api/kraken/..., /api/xaus/...), which calls the sources, keeps a short
   copy of each answer and spaces out the calls.

   The web edition is a plain web page with no server behind it, so this
   file does the same job inside the page: each viewer's own browser asks
   Kraken and xaus.com directly (both allow that from any page), keeps a
   short copy of each answer, shows the last good copy if a refresh fails,
   and holds the xaus.com chart calls to 12 in any minute (the limit is 20).

   api(url) takes the same addresses and returns the same shapes either way,
   so nothing else in the terminal needs to know which one answered.
   ========================================================================== */
import { getJson, WEB } from '../util.js';

export const SOURCES = { kraken: 'https://api.kraken.com/0/public', xaus: 'https://xaus.com/api/v1' };

const KRAKEN_INTERVALS = new Set(['1', '5', '15', '30', '60', '240', '1440', '10080', '21600']);
const XAUS_SYMBOLS = new Set(['xau', 'silver', 'bitcoin', 'sp500', 'nasdaq', 'dxy', 'eurusd', 'oil', 'platinum', 'palladium']);
const XAUS_INTERVALS = new Set(['1m', '2m', '5m', '15m', '30m', '60m', '1h', '1d', '1wk', '1mo']);
const XAUS_RANGES = new Set(['1d', '5d', '1mo', '3mo', '6mo', 'ytd', '1y', '2y', '5y', '10y', 'max']);
const PAIR = /^[A-Za-z0-9.]{1,16}\/[A-Z]{3,5}$/;

const cache = new Map();          // key -> { until, at, payload }
const flying = new Map();         // key -> the request in flight, so two panels asking together make one call
export const pace = { max: 12, windowMs: 60_000, stamps: [], queue: Promise.resolve() };      // xaus.com allows 20 chart calls a minute for each visitor: stay well inside it

/** Start work when fewer than pace.max paced calls began in the last pace.windowMs; otherwise wait for the oldest to age out. Calls keep their order. */
function paced(work) {
  const turn = pace.queue = pace.queue.then(async () => {
    for (;;) {
      const now = Date.now();
      pace.stamps = pace.stamps.filter((t) => now - t < pace.windowMs);
      if (pace.stamps.length < pace.max) break;
      await new Promise((r) => setTimeout(r, pace.stamps[0] + pace.windowMs - now + 5));
    }
    pace.stamps.push(Date.now());
  });
  return turn.then(work);
}

async function get(who, url, ms) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  let res;
  try { res = await fetch(url, { signal: ctl.signal }); }       // the browser's own cache is left on: both sources say how long each answer may be kept
  catch (err) {
    // a refusal for asking too often arrives without the header a browser needs to read it, so it looks like no answer at all
    throw new Error(err.name === 'AbortError' ? who + ' took too long to answer' : who + ' could not be reached' + (who === 'xaus.com' ? ' (or is asking this browser to slow down for a minute)' : ''));
  } finally { clearTimeout(timer); }
  if (!res.ok) throw new Error(who + ' answered ' + res.status);
  try { return await res.json(); } catch (err) { throw new Error(who + ' sent an answer that could not be read'); }
}

/** [payload, ageSeconds, stale]. A failed refresh serves the last good copy, marked stale. */
async function cached(key, ttl, produce) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return [hit.payload, (Date.now() - hit.at) / 1000, false];
  if (!flying.has(key)) {
    flying.set(key, (async () => {
      try {
        const payload = await produce();
        cache.set(key, { until: Date.now() + ttl * 1000, at: Date.now(), payload });
        if (cache.size > 200) for (const k of [...cache.keys()].slice(0, 60)) cache.delete(k);       // never grow without bound
        return [payload, 0, false];
      } catch (err) {
        const old = cache.get(key);
        if (old) return [old.payload, (Date.now() - old.at) / 1000, true];       // keep showing the last good numbers, flagged as old
        throw err;
      } finally { flying.delete(key); }
    })());
  }
  return flying.get(key);
}

async function kraken(path, params, ms) {
  const data = await get('Kraken', SOURCES.kraken + '/' + path + '?' + new URLSearchParams(params), ms);
  if (data.error && data.error.length) throw new Error('Kraken: ' + data.error.join(', '));
  return data.result;
}
const xaus = (path, params, ms) => get('xaus.com', SOURCES.xaus + '/' + path + (Object.keys(params).length ? '?' + new URLSearchParams(params) : ''), ms);

/** The same routes the local server has, answered from inside the page. */
export async function direct(url, ms = 15000) {
  const u = new URL(url, 'http://local'), q = Object.fromEntries(u.searchParams), route = u.pathname.replace(/^\/api\//, '');
  const round = (n) => Math.round(n * 10) / 10;
  if (route === 'kraken/ohlc') {
    const pair = q.pair || '', interval = q.interval || '60';
    if (!PAIR.test(pair) || !KRAKEN_INTERVALS.has(interval)) throw new Error('Unknown pair or interval');
    const params = { pair, interval };
    if (q.asset_class === 'tokenized_asset') params.asset_class = 'tokenized_asset';
    const [data, age, stale] = await cached('k-ohlc|' + pair + '|' + interval + '|' + (params.asset_class || ''), +interval <= 60 ? 20 : 120, () => kraken('OHLC', params, ms));
    const key = Object.keys(data).find((k) => k !== 'last');
    return { pair, interval: +interval, rows: key ? data[key] : [], age: round(age), stale };
  }
  if (route === 'kraken/ticker') {
    const tokenized = q.asset_class === 'tokenized_asset';
    const [data, age, stale] = await cached('k-ticker|' + tokenized, 25, () => kraken('Ticker', tokenized ? { asset_class: 'tokenized_asset' } : { assetVersion: '1' }, ms));
    return { tickers: data, age: round(age), stale };
  }
  if (route === 'xaus/spot') {
    const [data, age, stale] = await cached('x-spot', 25, () => xaus('spot', {}, ms));
    return { data, age: round(age), stale };
  }
  if (route === 'xaus/history') {
    const [data, age, stale] = await cached('x-history', 600, () => paced(() => xaus('history', { days: '370' }, ms)));
    return { data, age: round(age), stale };
  }
  if (route === 'xaus/intraday') {
    const [data, age, stale] = await cached('x-intraday', 120, () => xaus('intraday', { symbol: 'xau', hours: '48' }, ms));
    return { data, age: round(age), stale };
  }
  if (route === 'xaus/chart') {
    const symbol = q.symbol || '', interval = q.interval || '1d', range = q.range || '3mo';
    if (!XAUS_SYMBOLS.has(symbol) || !XAUS_INTERVALS.has(interval) || !XAUS_RANGES.has(range)) throw new Error('Unknown symbol, interval or range');
    const ttl = ['1m', '2m', '5m', '15m', '30m'].includes(interval) ? 90 : ['60m', '1h'].includes(interval) ? 240 : 600;
    const [data, age, stale] = await cached('x-chart|' + symbol + '|' + interval + '|' + range, ttl, () => paced(() => xaus('chart', { symbol, interval, range }, ms)));
    return { data, age: round(age), stale };
  }
  throw new Error('Unknown feed');
}

/** Ask for a feed: from the local server, or from the sources themselves in the web edition. */
export const api = (url, ms) => (WEB ? direct(url, ms) : getJson(url, ms));

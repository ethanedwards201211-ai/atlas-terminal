/* ==========================================================================
   Small shared helpers: building DOM, saving settings, formatting numbers.
   ========================================================================== */

export const $ = (sel, root = document) => root.querySelector(sel);

/** True in the web edition: the copy published as a plain web page, with no local server behind it.
    It is switched on by <meta name="atlas-mode" content="web"> (the published page has it) or by ?web=1 for a try-out. */
export const WEB = typeof document !== 'undefined' && (document.querySelector('meta[name="atlas-mode"]')?.content === 'web' || /[?&]web=1\b/.test(location.search));

/** h('div', { class: 'x', onclick: fn }, 'text', child) -> element */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

/** Settings kept in this browser, under one prefix. */
export const store = {
  get(key, fallback) { try { const v = localStorage.getItem('atlas.' + key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } },
  set(key, value) { try { localStorage.setItem('atlas.' + key, JSON.stringify(value)); } catch (e) { /* private window: carry on without saving */ } },
};

/** Minimal event hub. */
export class Bus {
  constructor() { this.subs = new Map(); }
  on(type, fn) { if (!this.subs.has(type)) this.subs.set(type, new Set()); this.subs.get(type).add(fn); return () => this.subs.get(type).delete(fn); }
  emit(type, detail) { const set = this.subs.get(type); if (set) for (const fn of [...set]) { try { fn(detail); } catch (e) { console.error(e); } } }
}

export async function getJson(url, ms = 15000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'The server answered ' + res.status);
    return body;
  } finally { clearTimeout(timer); }
}

/* ---- numbers ------------------------------------------------------------ */
const nf = new Map();
function fixed(dp) { if (!nf.has(dp)) nf.set(dp, new Intl.NumberFormat('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })); return nf.get(dp); }

/** Decimal places that suit a price when the market doesn't tell us. */
export function autoDp(v) { const a = Math.abs(v); return a >= 1000 ? 2 : a >= 100 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 5 : 7; }

export const fmt = {
  price(v, dp) { return v == null || !isFinite(v) ? '\u2014' : fixed(dp == null ? autoDp(v) : Math.min(8, dp)).format(v); },
  /** +1.24% / −0.30%  (a real minus sign, so columns line up) */
  pct(v, dp = 2) { return v == null || !isFinite(v) ? '\u2014' : (v > 0 ? '+' : v < 0 ? '\u2212' : '') + fixed(dp).format(Math.abs(v)) + '%'; },
  signed(v, dp) { return v == null || !isFinite(v) ? '\u2014' : (v > 0 ? '+' : v < 0 ? '\u2212' : '') + fixed(dp == null ? autoDp(v) : dp).format(Math.abs(v)); },
  /** 1.2K, 3.4M, 5.6B */
  compact(v) {
    if (v == null || !isFinite(v)) return '\u2014';
    const a = Math.abs(v);
    return a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : a >= 1 ? v.toFixed(2) : v.toPrecision(3);
  },
  qty(v) { const a = Math.abs(v); return a >= 1000 ? fmt.compact(v) : a >= 1 ? v.toFixed(3) : v.toFixed(5); },
  clock(ms, seconds = true) { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hour12: false }); },
  /** "12s", "4m", "3h", "2d" */
  ago(ms) { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? Math.round(s) + 's' : s < 3600 ? Math.round(s / 60) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd'; },
  /** 1h 05m / 12m 30s until something */
  span(sec) { sec = Math.max(0, Math.round(sec)); const hrs = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60; return hrs ? hrs + 'h ' + String(m).padStart(2, '0') + 'm' : m + 'm ' + String(s).padStart(2, '0') + 's'; },
};

export const dir = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Run fn at most once per animation frame, however often it is asked for. */
export function perFrame(fn) { let queued = false; return () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fn(); }); }; }

/** Tiny line chart with a glow, for table rows. values: numbers, oldest first. */
export function sparkline(canvas, values, color) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, hh = canvas.clientHeight;
  if (!w || !hh) return;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr); }
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
  const pts = values.filter((v) => v != null && isFinite(v)); if (pts.length < 2) return;
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1, pad = 2.5;
  g.beginPath();
  pts.forEach((v, i) => { const x = pad + (w - 2 * pad) * i / (pts.length - 1), y = pad + (hh - 2 * pad) * (1 - (v - lo) / span); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
  g.lineWidth = 1.25; g.lineJoin = 'round'; g.strokeStyle = color; g.shadowColor = color; g.shadowBlur = 5; g.stroke();
}

/** Simple moving average over closes. Returns [{time, value}] aligned to the bars. */
export function sma(bars, n) {
  const out = []; let sum = 0;
  for (let i = 0; i < bars.length; i++) { sum += bars[i].close; if (i >= n) sum -= bars[i - n].close; if (i >= n - 1) out.push({ time: bars[i].time, value: sum / n }); }
  return out;
}

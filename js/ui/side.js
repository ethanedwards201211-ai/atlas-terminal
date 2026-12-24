/* ==========================================================================
   The smaller panels: headlines, movers, the currency table, and the market
   sessions clock.
   ========================================================================== */
import { CONFIG, SESSIONS } from '../config.js';
import { h, fmt, dir, getJson, store, WEB } from '../util.js';

/* ---- headlines ---------------------------------------------------------------- */
export class News {
  constructor(root, market) {
    Object.assign(this, { root, market, items: [], group: store.get('news.group', 'all') });
    if (WEB) return this.web();
    this.sub = h('span', { class: 'p-sub' });
    this.list = h('div', { class: 'news-list' });
    const chip = (id, label) => h('button', { type: 'button', 'data-g': id, onclick: () => { this.group = id; store.set('news.group', id); this.draw(); } }, label);
    this.chips = h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter headlines' }, chip('all', 'All'), chip('markets', 'Markets'), chip('crypto', 'Crypto'));
    root.replaceChildren(h('header', { class: 'p-head' }, h('h2', {}, 'Headlines'), this.sub, this.chips), this.list);
    this.draw();
    this.load(); setInterval(() => { if (!document.hidden) this.load(); }, CONFIG.newsEveryMs);
    setInterval(() => { if (!document.hidden && this.items.length) this.draw(); }, 60_000);        // keep the "5m" ages honest
  }
  /** The web edition has no server to read news feeds with, so it shows TradingView's own headlines widget instead. */
  web() {
    const KINDS = { all: { feedMode: 'all_symbols' }, crypto: { feedMode: 'market', market: 'crypto' }, forex: { feedMode: 'market', market: 'forex' } };
    if (!KINDS[this.group]) this.group = 'all';
    const mount = () => {
      for (const b of this.chips.children) b.classList.toggle('on', b.dataset.g === this.group);
      const script = h('script', { src: 'https://s3.tradingview.com/external-embedding/embed-widget-timeline.js', async: true });
      script.textContent = JSON.stringify({ ...KINDS[this.group], isTransparent: true, displayMode: 'regular', width: '100%', height: '100%', colorTheme: 'dark', locale: 'en' });
      this.list.replaceChildren(h('div', { class: 'tradingview-widget-container' },
        h('div', { class: 'tradingview-widget-container__widget' }),
        h('div', { class: 'tradingview-widget-copyright' }, h('a', { href: 'https://www.tradingview.com/', rel: 'noopener nofollow', target: '_blank' }, 'Track all markets on TradingView')),
        script));
      const token = this.token = (this.token || 0) + 1, started = Date.now();
      let dead = false;
      const check = () => {
        if (token !== this.token) return;
        if (this.list.querySelector('iframe')) { this.market.setFeed('news', 'ok', 'TradingView headlines'); return this.market.mark('Headlines', true, 'TradingView\u2019s headlines widget (the web edition cannot read news feeds itself)'); }
        if (!dead && Date.now() - started < 9000) return setTimeout(check, 500);
        this.list.replaceChildren(h('p', { class: 'empty' }, 'TradingView\u2019s headlines did not load. Check the internet connection. ', h('button', { type: 'button', class: 'btn', onclick: mount }, 'Try again')));
        this.market.setFeed('news', 'down', 'TradingView headlines did not load'); this.market.mark('Headlines', false, 'TradingView\u2019s headlines widget did not load');
      };
      script.onerror = () => { dead = true; };
      setTimeout(check, 500);
    };
    const chip = (id, label) => h('button', { type: 'button', 'data-g': id, onclick: () => { this.group = id; store.set('news.group', id); mount(); } }, label);
    this.chips = h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter headlines' }, chip('all', 'All'), chip('crypto', 'Crypto'), chip('forex', 'Forex'));
    this.list = h('div', { class: 'news-list news-tv' });
    this.root.replaceChildren(h('header', { class: 'p-head' }, h('h2', {}, 'Headlines'), h('span', { class: 'p-sub' }, 'by TradingView'), this.chips), this.list);
    mount();
  }
  async load() {
    try {
      const res = await getJson('/api/news', 25000);
      this.items = res.items; this.sources = res.sources;
      const down = res.sources.filter((s) => !s.ok).map((s) => s.source);
      this.market.setFeed('news', res.stale ? 'stale' : down.length ? 'stale' : 'ok', down.length ? 'Not answering: ' + down.join(', ') : res.sources.length + ' sources');
      this.error = null;
      this.market.mark('Headlines', down.length === 0, res.items.length + ' headlines from ' + (res.sources.length - down.length) + ' of ' + res.sources.length + ' sources' + (down.length ? '; not answering: ' + down.join(', ') : ''));
    } catch (err) { this.error = err.message; this.market.setFeed('news', 'down', 'Offline: ' + err.message); this.market.mark('Headlines', false, err.message); }
    this.draw();
  }
  draw() {
    for (const b of this.chips.children) b.classList.toggle('on', b.dataset.g === this.group);
    const rows = this.items.filter((n) => this.group === 'all' || n.group === this.group).slice(0, 40);
    this.sub.textContent = this.sources ? this.sources.filter((s) => s.ok).length + ' of ' + this.sources.length + ' sources' : '';
    if (!rows.length) {
      this.list.replaceChildren(h('p', { class: 'empty' }, this.error ? 'Headlines did not load: ' + this.error + '. The terminal tries again every few minutes.' : this.items.length ? 'No headlines in this group right now.' : 'Loading headlines\u2026'));
      return;
    }
    this.list.replaceChildren(...rows.map((n) => h('a', { class: 'news', href: n.link, target: '_blank', rel: 'noopener noreferrer' },
      h('span', { class: 'num when' }, n.ts ? fmt.ago(n.ts * 1000) : ''), h('span', { class: 'src' }, n.source), h('span', { class: 'ttl' }, n.title))));
  }
}

/* ---- movers -------------------------------------------------------------------- */
export class Movers {
  constructor(root, market, onPick) {
    Object.assign(this, { root, market, onPick });
    this.body = h('div', { class: 'movers' });
    this.sub = h('p', { class: 'foot' }, 'Kraken dollar markets, change since 00:00 UTC. Markets under $400K of daily turnover are left out.');
    root.replaceChildren(this.body, this.sub);
    this.body.append(h('p', { class: 'empty' }, 'Loading movers\u2026'));
    this.load(); setInterval(() => { if (!document.hidden) this.load(); }, CONFIG.moversEveryMs);
  }
  async load() {
    try {
      const res = await this.market.movers();
      if (!res.count) throw new Error('no markets came back');
      const top = Math.max(...res.up.map((r) => Math.abs(r.pct)), ...res.down.map((r) => Math.abs(r.pct)), 0.01);
      const col = (title, rows) => h('div', { class: 'mv-col' }, h('h3', {}, title), rows.map((r) => {
        const m = this.market.get(r.id);
        return h('button', { type: 'button', class: 'mv ' + dir(r.pct), style: '--w:' + (Math.abs(r.pct) / top * 100).toFixed(1) + '%', title: m ? m.name : r.base, onclick: () => this.onPick(r.id), disabled: !m },
          h('b', {}, r.base), h('span', { class: 'num dim' }, fmt.price(r.last)), h('span', { class: 'num pct' }, fmt.pct(r.pct)));
      }));
      this.body.replaceChildren(col('Rising', res.up.filter((r) => r.pct > 0)), col('Falling', res.down.filter((r) => r.pct < 0)));
    } catch (err) {
      if (!this.body.querySelector('.mv')) this.body.replaceChildren(h('p', { class: 'empty' }, 'Movers did not load: ' + err.message + '. Trying again in a minute.'));
    }
  }
}

/* ---- currency table --------------------------------------------------------------- */
export class FxTable {
  constructor(root, market, bus) {
    Object.assign(this, { root, market });
    this.table = h('table', { class: 'fx' });
    this.foot = h('p', { class: 'foot' });
    root.replaceChildren(h('div', { class: 'fx-wrap' }, this.table), this.foot);
    bus.on('rates', () => this.draw());
    this.draw();
  }
  draw() {
    const { codes, at } = this.market.matrix();
    if (!codes.length) { this.table.replaceChildren(h('caption', { class: 'empty' }, 'Waiting for the currency table\u2026')); return; }
    const cell = (a, b) => { if (a === b) return h('td', { class: 'num dim' }, '\u2014'); const v = this.market.cross(a, b); return h('td', { class: 'num' }, fmt.price(v, v >= 100 ? 2 : v >= 10 ? 3 : v >= 0.1 ? 4 : 5)); };
    this.table.replaceChildren(
      h('thead', {}, h('tr', {}, h('td', {}), codes.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, codes.map((a) => h('tr', {}, h('th', { scope: 'row' }, a), codes.map((b) => cell(a, b))))));
    this.foot.textContent = 'Each row shows what 1 unit of that currency buys of the others. Reference rates from xaus.com as of ' + fmt.clock(at, false) + ': indicative, not dealing prices. EUR/USD and GBP/USD in the Markets panel are live.';
  }
}

/* ---- sessions ------------------------------------------------------------------------ */
const zoneFmt = new Map();
function local(tz, date) {
  let f = zoneFmt.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); zoneFmt.set(tz, f); }
  const o = {}; for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return { day: o.weekday, hours: +o.hour + +o.minute / 60, text: o.hour + ':' + o.minute };
}
const isOpen = (s, date) => { const t = local(s.tz, date); return t.day !== 'Sat' && t.day !== 'Sun' && t.hours >= s.open && t.hours < s.close; };
/** Each session as it stands now, for the assistant: [{ name, kind, open, clock (its local time), flipAt (ms: when it next opens or closes) }]. */
export function sessionsNow(now = new Date()) {
  return SESSIONS.map((s) => {
    const open = isOpen(s, now), first = Math.ceil(now.getTime() / 300000) * 300000; let flipAt = null;
    for (let t = first; t < first + 4 * 86400000; t += 300000) { if (isOpen(s, new Date(t)) !== open) { flipAt = t; break; } }
    return { name: s.name, kind: s.kind, open, clock: local(s.tz, now).text, flipAt };
  });
}

export class Sessions {
  constructor(root) {
    this.root = root;
    this.rows = h('div', { class: 'sess' });
    this.line = h('p', { class: 'foot' });
    root.replaceChildren(h('header', { class: 'p-head' }, h('h2', {}, 'Sessions'), h('span', { class: 'p-sub', title: 'Standard opening hours. Bank holidays and early closes are not modelled.' }, 'standard hours, no holidays')), this.rows, this.line);
    this.draw(); setInterval(() => { if (!document.hidden) this.draw(); }, 30_000);
  }
  /** The next session to open or close: { name, opens, at (ms) }. */
  next() {
    if (!this.events || this.events.some((e) => e.at <= Date.now())) this.draw();
    return this.events.slice().sort((a, b) => a.at - b.at)[0] || null;
  }
  draw() {
    const now = new Date(), midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    const SLOT = 15 * 60000, slots = 96, nowPct = (now - midnight) / 864000;
    const open = [];
    this.events = [];
    const rows = SESSIONS.map((s) => {
      // today's bar, in quarter hours of local time
      const bands = []; let start = null;
      for (let i = 0; i <= slots; i++) {
        const on = i < slots && isOpen(s, new Date(midnight.getTime() + i * SLOT));
        if (on && start == null) start = i;
        if (!on && start != null) { bands.push([start, i]); start = null; }
      }
      // when it next opens or closes: sessions change on the hour or half hour, so five-minute steps land on it
      const state = isOpen(s, now); let flip = null;
      const first = Math.ceil(now.getTime() / 300000) * 300000;
      for (let t = first; t < first + 4 * 86400000; t += 300000) { if (isOpen(s, new Date(t)) !== state) { flip = t; break; } }
      if (state) open.push(s);
      if (flip) this.events.push({ name: s.name, opens: !state, at: flip });
      return h('div', { class: 'sess-row' + (state ? ' open' : '') },
        h('span', { class: 'nm' }, s.name), h('span', { class: 'num clock' }, local(s.tz, now).text),
        h('span', { class: 'track' }, bands.map(([a, b]) => h('i', { style: 'left:' + (a / slots * 100) + '%;width:' + ((b - a) / slots * 100) + '%' })), h('u', { style: 'left:' + nowPct.toFixed(2) + '%' })),
        h('span', { class: 'num until' }, flip ? (state ? 'closes ' : 'opens ') + fmt.span((flip - now.getTime()) / 1000).replace(/ \d+s$/, '') : ''));
    });
    this.rows.replaceChildren(h('div', { class: 'sess-row scale', 'aria-hidden': 'true' }, h('span', {}), h('span', {}), h('span', { class: 'track' }, [0, 12, 24].map((hr) => h('b', { style: 'left:' + (hr / 24 * 100) + '%' }, String(hr).padStart(2, '0')))), h('span', {})), ...rows);
    const fx = open.filter((s) => s.kind === 'fx').map((s) => s.name);
    this.line.textContent = (fx.length > 1 ? 'Overlap now: ' + fx.join(' and ') + '. ' : fx.length ? '' : 'No currency session is open right now. ') + 'Each bar is today, midnight to midnight in your own time, with the vertical line at now. Crypto trades around the clock.';
  }
}

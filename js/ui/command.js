/* ==========================================================================
   The command line. Type a market ("gold", "btc 15m", "aapl"), or a command
   ("grid", "tv", "alert gold > 3700"), press Enter. A sentence that is
   neither ("draw a line at 3650") is handed to the assistant panel.

   To add a command: put a line in COMMANDS. `run` gets the actions object
   that app.js passes in.
   ========================================================================== */
import { TIMEFRAMES } from '../config.js';
import { h, fmt, dir } from '../util.js';

const COMMANDS = [
  { word: 'trade', hint: 'One chart with order book, headlines and tools', run: (a) => a.workspace('trade') },
  { word: 'grid', hint: 'Four charts side by side', run: (a) => a.workspace('grid') },
  { word: 'backtest', hint: 'Test a set of trading rules on the candles on the chart', run: (a) => a.workspace('test') },
  { word: 'tv', hint: 'Show this chart on TradingView', run: (a) => a.source('tv') },
  { word: 'native', hint: 'Show this chart with the terminal\u2019s own candles', run: (a) => a.source('native') },
  { word: 'movers', hint: 'Biggest risers and fallers on Kraken today', run: (a) => a.tab('movers') },
  { word: 'fx', hint: 'Currency table', run: (a) => a.tab('fx') },
  { word: 'alerts', hint: 'Price alerts', run: (a) => a.tab('alerts') },
  { word: 'size', hint: 'Position size calculator', run: (a) => a.tab('size') },
  { word: 'pin', hint: 'Keep this market at the top of the Markets panel', run: (a) => a.pin(true) },
  { word: 'unpin', hint: 'Take this market out of the Pinned group', run: (a) => a.pin(false) },
  { word: 'status', hint: 'Feed status report: every data source and how its last answer went', run: (a) => a.status() },
  { word: 'theme', hint: 'Switch the look: Mission or Atlas', run: (a) => a.theme() },
  { word: 'assistant', hint: 'Open the assistant: read the chart, open markets, draw on it', run: (a) => a.assistant() },
  { word: 'help', hint: 'Every command, and what the price tags mean', run: (a) => a.help() },
];
const TF = new Map(TIMEFRAMES.map((t) => [t.id.toLowerCase(), t.id]));
const ALERT = /^alert\s+(.+?)\s*(>=?|<=?|above|over|below|under)\s*\$?([\d,]*\.?\d+)$/i;

export class CommandLine {
  constructor(input, list, msg, market, actions) {
    Object.assign(this, { input, list, msg, market, actions, items: [], at: -1 });
    input.addEventListener('input', () => { this.say(''); this.suggest(); });
    input.addEventListener('keydown', (e) => this.key(e));
    input.addEventListener('focus', () => this.suggest());
    input.addEventListener('blur', () => setTimeout(() => this.close(), 120));
    document.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.querySelector('dialog[open]');
      if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); input.focus(); input.select(); }
    });
  }

  /** Split "btc 15m" into the market text and a timeframe. A half-typed timeframe ("btc 15") is set aside too, so suggestions keep coming. */
  split(text) {
    const words = text.trim().split(/\s+/), last = (words[words.length - 1] || '').toLowerCase();
    if (words.length < 2) return { text: text.trim(), tf: null };
    if (TF.has(last)) return { text: words.slice(0, -1).join(' '), tf: TF.get(last) };
    const starts = [...TF.keys()].filter((k) => k.startsWith(last));
    if (/^\d/.test(last) && starts.length) return { text: words.slice(0, -1).join(' '), tf: starts.length === 1 ? TF.get(starts[0]) : null };
    return { text: text.trim(), tf: null };
  }

  /** What was typed, without a leading slash: "/help" means help. */
  text() { return this.input.value.trim().replace(/^\/+\s*/, ''); }

  suggest() {
    const raw = this.text(), low = raw.toLowerCase();
    this.items = [];
    if (raw && !low.startsWith('alert ')) {
      const { text, tf } = this.split(raw);
      for (const m of this.market.search(text, 7)) this.items.push({ kind: 'market', m, tf });
      for (const c of COMMANDS) if (c.word.startsWith(low)) this.items.push({ kind: 'command', c });
    } else if (low.startsWith('alert')) {
      this.items.push({ kind: 'hint', text: 'alert gold > 3700', hint: 'Tell me when gold rises to 3,700. Use < for falls to.' });
    }
    this.at = this.items.length && this.items[0].kind !== 'hint' ? 0 : -1;
    this.draw();
  }
  draw() {
    const open = this.items.length > 0 && document.activeElement === this.input;
    this.list.hidden = !open; this.input.setAttribute('aria-expanded', String(open));
    this.list.replaceChildren(...this.items.map((it, i) => {
      const on = i === this.at;
      let kids;
      if (it.kind === 'market') {
        const q = this.market.quote(it.m.id), tag = this.market.tag(it.m, q);
        kids = [h('b', {}, it.m.ticker), h('span', { class: 'nm' }, it.m.name + (it.tf ? '  \u00b7  ' + it.tf : '')), h('span', { class: 'num' }, q && q.last != null ? fmt.price(q.last, it.m.dp) : ''), h('span', { class: 'num pct ' + (q ? dir(q.pct) : 'flat') }, q && q.pct != null ? fmt.pct(q.pct) : ''), h('span', { class: 'tag', 'data-t': tag }, tag)];
      } else if (it.kind === 'command') kids = [h('b', {}, it.c.word), h('span', { class: 'nm' }, it.c.hint)];
      else kids = [h('b', {}, it.text), h('span', { class: 'nm' }, it.hint)];
      return h('div', { class: 'opt ' + it.kind + (on ? ' on' : ''), role: 'option', id: 'cmd-opt-' + i, 'aria-selected': String(on), onmousedown: (e) => { e.preventDefault(); if (it.kind !== 'hint') this.run(it); } }, kids);
    }));
    if (this.at >= 0 && open) this.input.setAttribute('aria-activedescendant', 'cmd-opt-' + this.at); else this.input.removeAttribute('aria-activedescendant');
  }
  close() { this.items = []; this.at = -1; this.draw(); }
  say(text) { this.msg.textContent = text; this.msg.hidden = !text; }

  key(e) {
    if (e.key === '/' && !this.input.value) { e.preventDefault(); return; }      // the shortcut key, pressed when the box already has the cursor
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!this.items.length) return;
      e.preventDefault();
      this.at = (this.at + (e.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
      this.draw();
    } else if (e.key === 'Escape') {
      if (this.input.value) { this.input.value = ''; this.say(''); this.close(); } else this.input.blur();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.enter();
    }
  }

  enter() {
    const raw = this.text(), low = raw.toLowerCase();
    if (!raw) return;
    const alert = raw.match(ALERT);
    if (alert) {
      const m = this.market.resolve(alert[1]);
      if (!m) return this.say('No market matches \u201c' + alert[1] + '\u201d.');
      const problem = this.actions.alert(m.id, alert[2].startsWith('>') || /above|over/i.test(alert[2]) ? '>' : '<', parseFloat(alert[3].replace(/,/g, '')));
      return problem ? this.say(problem) : this.done('Alert added for ' + m.ticker + '.');
    }
    if (low.startsWith('alert')) return this.say('Write it like this: alert gold > 3700');
    const look = low.match(/^theme\s+(\w+)$/);
    if (look) { const problem = this.actions.theme(look[1]); return problem ? this.say(problem) : this.done(); }
    if (TF.has(low)) { this.actions.timeframe(TF.get(low)); return this.done(); }
    const exact = COMMANDS.find((c) => c.word === low);
    if (exact && !(this.at >= 0 && this.items[this.at] && this.items[this.at].kind === 'market' && this.items[this.at].m.ticker.toLowerCase() === low)) { exact.run(this.actions); return this.done(); }
    const picked = this.at >= 0 ? this.items[this.at] : null;
    if (picked && picked.kind !== 'hint') return this.run(picked);
    const { text, tf } = this.split(raw), m = this.market.resolve(text);
    if (m) return this.run({ kind: 'market', m, tf });
    if (raw.split(/\s+/).length >= 2) { this.actions.ask(raw); return this.done(); }       // a sentence, not a market: the assistant takes it
    this.say('Nothing matches \u201c' + raw + '\u201d. Try a name like gold or bitcoin, or type help.');
  }
  run(it) {
    if (it.kind === 'market') this.actions.pick(it.m.id, it.tf); else it.c.run(this.actions);
    this.done();
  }
  done(text) { this.input.value = ''; this.close(); this.say(text || ''); this.input.blur(); if (text) setTimeout(() => { if (this.msg.textContent === text) this.say(''); }, 4000); }
}

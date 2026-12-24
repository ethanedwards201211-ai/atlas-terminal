/* ==========================================================================
   Two tools for the market on the main chart:
     Alerts     tell me when a price crosses a level (while this page is open)
     Size       how big a position a chosen risk allows, from entry and stop
   Both are arithmetic on prices you choose. Neither places or suggests a trade.
   ========================================================================== */
import { h, fmt, store } from '../util.js';

/* ---- alerts ----------------------------------------------------------------------- */
export class Alerts {
  constructor(root, market, bus, toast) {
    Object.assign(this, { root, market, bus, toast, list: store.get('alerts', []), sound: store.get('alerts.sound', false) });
    this.who = h('b', {});
    this.op = h('select', { 'aria-label': 'Direction' }, h('option', { value: '>' }, 'rises to'), h('option', { value: '<' }, 'falls to'));
    this.level = h('input', { type: 'number', step: 'any', inputmode: 'decimal', placeholder: 'price', 'aria-label': 'Price level', required: true });
    this.err = h('p', { class: 'form-err', role: 'alert' });
    this.rows = h('div', { class: 'alert-list' });
    this.soundBtn = h('button', { type: 'button', class: 'tog', onclick: () => { this.sound = !this.sound; store.set('alerts.sound', this.sound); this.drawOpts(); if (this.sound) this.beep(); } }, 'Sound');
    this.noteBtn = h('button', { type: 'button', class: 'tog', onclick: () => this.askNotify() }, 'Desktop notification');
    root.replaceChildren(
      h('form', { class: 'alert-form', onsubmit: (e) => { e.preventDefault(); this.add(this.id, this.op.value, parseFloat(this.level.value)); } },
        h('span', { class: 'lead' }, 'Tell me when ', this.who), this.op, this.level, h('button', { type: 'submit', class: 'btn' }, 'Add alert')),
      this.err, this.rows,
      h('div', { class: 'opts' }, this.soundBtn, this.noteBtn),
      h('p', { class: 'foot' }, 'Alerts are checked in this browser tab, so they only fire while the terminal is open. They are saved on this computer.'));
    bus.on('quote', (id) => this.check(id));
    this.level.addEventListener('focus', () => this.hint());
    this.drawOpts(); this.draw();
  }
  /** The market the form applies to follows the main chart. */
  show(id) {
    const m = this.market.get(id); if (!m) return;
    this.id = id; this.who.textContent = m.ticker;
    this.level.value = ''; this.hint();
    this.err.textContent = m.feed === 'tv' ? m.name + ' is chart only, so there is no price here to watch.' : '';
  }
  /** Show the current price in the empty level box, as a guide to what to type. */
  hint() { const m = this.market.get(this.id), q = this.market.quote(this.id); this.level.placeholder = m && q && q.last != null ? 'now ' + (+q.last.toFixed(m.dp != null ? m.dp : 2)) : 'price'; }
  /** Returns an error sentence, or '' when the alert was added. */
  add(id, op, level) {
    const m = this.market.get(id), q = this.market.quote(id);
    let problem = '';
    if (!m) problem = 'Pick a market first.';
    else if (m.feed === 'tv') problem = m.name + ' is chart only, so there is no price here to watch.';
    else if (!(level > 0)) problem = 'Enter the price to watch for.';
    else if (!q || q.last == null) problem = 'No price for ' + m.ticker + ' yet. Try again once it loads.';
    else if (op === '>' ? q.last >= level : q.last <= level) problem = m.ticker + ' is already ' + (op === '>' ? 'at or above' : 'at or below') + ' ' + fmt.price(level, m.dp) + ' (now ' + fmt.price(q.last, m.dp) + ').';
    this.err.textContent = problem;
    if (problem) return problem;
    this.list.unshift({ key: Date.now().toString(36), id, op, level, made: Date.now(), hit: null });
    this.level.value = '';
    this.keep(); this.draw();
    return '';
  }
  check(id) {
    const q = this.market.quote(id);
    if (!q || q.last == null || q.stale) return;
    let changed = false;
    for (const a of this.list) {
      if (a.id !== id || a.hit || !(a.op === '>' ? q.last >= a.level : q.last <= a.level)) continue;
      a.hit = Date.now(); a.at = q.last; changed = true;
      const m = this.market.get(id), text = m.ticker + ' ' + (a.op === '>' ? 'rose to ' : 'fell to ') + fmt.price(a.level, m.dp) + '. Now ' + fmt.price(q.last, m.dp) + '.';
      this.toast(text, 'alert');
      if (this.sound) this.beep();
      if (window.Notification && Notification.permission === 'granted') { try { new Notification('ATLAS//TERMINAL', { body: text }); } catch (e) { /* some browsers only allow these from a service worker */ } }
    }
    if (changed) { this.keep(); this.draw(); }
  }
  keep() { this.list = this.list.slice(0, 40); store.set('alerts', this.list); this.bus.emit('alerts', this.list.filter((a) => !a.hit).length); }
  /** For the assistant: the alerts still waiting to fire. */
  waiting() { return this.list.filter((a) => !a.hit); }
  /** For the assistant: remove every alert, or only one market's. Returns how many went. */
  clear(id) { const before = this.list.length; this.list = id ? this.list.filter((a) => a.id !== id) : []; this.keep(); this.draw(); return before - this.list.length; }
  async askNotify() {
    if (!window.Notification) { this.err.textContent = 'This browser has no desktop notifications.'; return; }
    if (Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission === 'denied') this.err.textContent = 'Notifications are blocked for this page. Allow them in the browser\u2019s site settings.';
    this.drawOpts();
  }
  beep() {
    try {
      this.audio = this.audio || new (window.AudioContext || window.webkitAudioContext)();
      const t = this.audio.currentTime, osc = this.audio.createOscillator(), gain = this.audio.createGain();
      osc.frequency.setValueAtTime(880, t); osc.frequency.setValueAtTime(1320, t + 0.12);
      gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      osc.connect(gain).connect(this.audio.destination); osc.start(t); osc.stop(t + 0.32);
    } catch (e) { /* no audio device */ }
  }
  drawOpts() {
    this.soundBtn.classList.toggle('on', this.sound); this.soundBtn.setAttribute('aria-pressed', this.sound);
    const on = !!window.Notification && Notification.permission === 'granted';
    this.noteBtn.classList.toggle('on', on); this.noteBtn.setAttribute('aria-pressed', on);
  }
  draw() {
    if (!this.list.length) { this.rows.replaceChildren(h('p', { class: 'empty' }, 'No alerts yet. Pick a market, set a level above or below its price, and add it.')); return; }
    this.rows.replaceChildren(...this.list.map((a) => {
      const m = this.market.get(a.id) || { ticker: a.id, dp: 2 };
      return h('div', { class: 'alert' + (a.hit ? ' hit' : '') },
        h('b', {}, m.ticker), h('span', {}, a.op === '>' ? 'rises to' : 'falls to'), h('span', { class: 'num' }, fmt.price(a.level, m.dp)),
        h('span', { class: 'dim state' }, a.hit ? 'reached at ' + fmt.clock(a.hit) : 'waiting'),
        h('button', { type: 'button', class: 'x', 'aria-label': 'Remove alert for ' + m.ticker, onclick: () => { this.list = this.list.filter((x) => x !== a); this.keep(); this.draw(); } }, '\u00d7'));
    }));
  }
}

/* ---- position size -------------------------------------------------------------------- */
export class SizeCalc {
  constructor(root, market, bus) {
    Object.assign(this, { root, market });
    const saved = store.get('size', { ccy: 'GBP', balance: '', risk: '1' });
    const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
    const num = (v, ph) => h('input', { type: 'number', step: 'any', min: '0', inputmode: 'decimal', value: v, placeholder: ph, oninput: () => this.draw() });
    this.ccy = h('select', { onchange: () => this.draw() }, ['GBP', 'USD', 'EUR'].map((c) => h('option', { value: c, selected: c === saved.ccy }, c)));
    this.balance = num(saved.balance, '10000'); this.risk = num(saved.risk, '1'); this.entry = num('', 'entry'); this.stop = num('', 'stop'); this.target = num('', 'optional');
    this.who = h('span', { class: 'p-sub' });
    this.out = h('dl', { class: 'figs' });
    this.note = h('p', { class: 'foot' });
    root.replaceChildren(
      h('div', { class: 'size-form' }, field('Account currency', this.ccy), field('Balance', this.balance), field('Risk per trade, %', this.risk),
        field('Entry price', this.entry), field('Stop price', this.stop), field('Target price', this.target),
        h('button', { type: 'button', class: 'btn', onclick: () => { const q = this.market.quote(this.id); if (q && q.last != null) { this.entry.value = +q.last.toFixed(this.m.dp != null ? this.m.dp : 4); this.draw(); } } }, 'Use current price')),
      this.out, this.note);
    bus.on('quote', (id) => { if (id === 'K:GBP/USD' || id === 'K:EUR/USD') this.draw(); });
    bus.on('rates', () => this.draw());
  }
  show(id) { const m = this.market.get(id); if (!m) return; this.id = id; this.m = m; this.entry.value = ''; this.stop.value = ''; this.target.value = ''; this.draw(); }

  /** Dollars per one unit of the account currency: the live Kraken rate if it is there, else the reference table. */
  usdPer(ccy) {
    if (ccy === 'USD') return { rate: 1, from: '' };
    const live = this.market.quote('K:' + ccy + '/USD');
    if (live && live.last && !live.wide) return { rate: live.last, from: 'live ' + ccy + '/USD' };
    const ref = this.market.cross(ccy, 'USD');
    return ref ? { rate: ref, from: 'reference ' + ccy + '/USD' } : { rate: null, from: '' };
  }
  draw() {
    const m = this.m; if (!m) return;
    const v = (el) => parseFloat(el.value), ccy = this.ccy.value, bal = v(this.balance), risk = v(this.risk), entry = v(this.entry), stop = v(this.stop), target = v(this.target);
    store.set('size', { ccy, balance: this.balance.value, risk: this.risk.value });
    const rows = [], add = (k, val, cls) => rows.push(h('div', { class: 'fig' }, h('dt', {}, k), h('dd', { class: 'num ' + (cls || '') }, val)));
    const dollar = m.feed === 'xaus' || (m.feed === 'kraken' && m.sym.endsWith('/USD'));
    if (!dollar) { this.out.replaceChildren(); this.note.textContent = m.ticker + ' is not priced in US dollars here, so this calculator does not cover it. Pick a dollar market such as gold, Bitcoin, EUR/USD or a share.'; return; }
    const fx = this.usdPer(ccy), sym = { GBP: '\u00a3', USD: '$', EUR: '\u20ac' }[ccy];
    if (!(bal > 0) || !(risk > 0) || !(entry > 0) || !(stop > 0)) { this.out.replaceChildren(); this.note.textContent = 'Enter your balance, the share of it you are willing to lose on one trade, and where you would get in and out for ' + m.ticker + '. The answer is how many units that risk allows.'; return; }
    if (entry === stop) { this.out.replaceChildren(); this.note.textContent = 'Entry and stop are the same price, so there is no distance to size against.'; return; }
    if (!fx.rate) { this.out.replaceChildren(); this.note.textContent = 'Waiting for a ' + ccy + '/USD rate to convert your balance.'; return; }
    const riskCcy = bal * risk / 100, riskUsd = riskCcy * fx.rate, dist = Math.abs(entry - stop), units = riskUsd / dist, long = stop < entry;
    add('Direction', long ? 'Long (stop below entry)' : 'Short (stop above entry)');
    add('Money at risk', sym + fmt.price(riskCcy, 2) + (ccy === 'USD' ? '' : '  =  $' + fmt.price(riskUsd, 2)));
    add('Stop distance', fmt.price(dist, m.dp) + '  (' + (dist / entry * 100).toFixed(2) + '%)');
    add('Size', fmt.price(units, units >= 100 ? 1 : 4) + ' ' + (m.unit || (m.cls === 'stock' ? 'shares' : m.cls === 'crypto' ? m.sym.split('/')[0] : 'units')), 'big');
    if (m.lot) add('In standard lots', (units / m.lot).toFixed(2) + '  (1 lot = ' + fmt.compact(m.lot) + ' ' + m.unit + ')');
    add('Position value', '$' + fmt.price(units * entry, 2) + (ccy === 'USD' ? '' : '  =  ' + sym + fmt.price(units * entry / fx.rate, 2)));
    add('Value vs balance', (units * entry / fx.rate / bal).toFixed(2) + '\u00d7');
    if (target > 0 && target !== entry) {
      const right = long ? target > entry : target < entry;
      if (right) { const gain = Math.abs(target - entry) * units; add('Reward to risk', (Math.abs(target - entry) / dist).toFixed(2) + ' to 1'); add('Gain at target', '$' + fmt.price(gain, 2) + (ccy === 'USD' ? '' : '  =  ' + sym + fmt.price(gain / fx.rate, 2)), 'up'); }
      else add('Target', 'on the wrong side of entry for a ' + (long ? 'long' : 'short'), 'warn');
    }
    this.out.replaceChildren(...rows);
    this.note.textContent = 'Arithmetic only: size = money at risk \u00f7 stop distance' + (fx.from ? ', converted at the ' + fx.from + ' rate' : '') + '. It ignores spread, fees, slippage and gaps, and your broker\u2019s contract size and margin rules may differ. Not advice.';
  }
}

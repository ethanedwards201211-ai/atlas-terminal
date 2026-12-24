/* ==========================================================================
   ATLAS//TERMINAL - start-up and wiring.

   Each panel lives in its own file under js/ui/ and knows nothing about the
   others. This file creates them, and passes along the one thing they share:
   which market is in focus.
   ========================================================================== */
import { DEFAULTS, TAGS } from './config.js';
import { Grid } from './ui/grid.js';
import { $, h, fmt, store, Bus, WEB } from './util.js';
import { Market } from './market.js';
import { ChartPanel } from './ui/chart.js';
import { Board, Tape } from './ui/board.js';
import { Depth } from './ui/depth.js';
import { News, Movers, FxTable, Sessions } from './ui/side.js';
import { Alerts, SizeCalc } from './ui/tools.js';
import { CommandLine } from './ui/command.js';
import { Backtest } from './ui/backtest.js';
import { Assistant } from './ui/assistant.js';
import { makeTools } from './assistant/tools.js';
import { THEMES, theme, setTheme, nextTheme } from './theme.js';

const bus = new Bus();
const market = new Market(bus);

if (WEB) {            // the web edition is a public page: say where the numbers come from, on the page itself
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  document.body.classList.add('is-web');
  $('#desk').after(h('footer', { class: 'web-foot' }, 'Data: ', link('https://www.kraken.com/', 'Kraken'), ' public feeds and ', link('https://xaus.com/', 'xaus.com'), ' (indicative prices). Charts and headlines: ', link('https://www.tradingview.com/', 'TradingView'), '. For watching markets only: not advice, and free prices can be late or wrong.'));
}
const desk = $('#desk');
const state = { ws: store.get('ws', 'trade'), tab: store.get('tab', 'movers'), ai: { trade: !(WEB && window.innerWidth <= 760), grid: false, test: false, ...store.get('ai.open', {}) } };      // on a phone the web edition starts with the assistant closed, so the markets sit right under the chart

/* ---- toasts -------------------------------------------------------------------- */
function toast(text, kind) {
  const el = h('div', { class: 'toast ' + (kind || ''), role: kind === 'alert' ? 'alert' : 'status' }, h('span', {}, text), h('button', { type: 'button', class: 'x', 'aria-label': 'Dismiss', onclick: () => el.remove() }, '\u00d7'));
  $('#toasts').append(el);
  if (kind !== 'alert') setTimeout(() => el.remove(), 6000);        // a price alert stays until you dismiss it
}

/* ---- panels --------------------------------------------------------------------- */
const main = new ChartPanel($('#chart'), market, bus, { key: 'main', id: DEFAULTS.focus, tf: '1h' });
let wall = null, building = false;                                    // the Grid workspace is only built the first time it is opened
function grid() {
  if (!wall && !building) {                                           // its charts announce themselves while it is being built: answer null until it exists
    building = true;
    wall = new Grid($('#grid'), market, bus, { pick: (id) => pick(id), onSelect: () => { if (state.ws === 'grid') refocus(); } });
    building = false;
  }
  return wall;
}
const active = () => (state.ws === 'grid' && grid() ? grid().activeChart() || main : main);       // the chart commands act on

const depth = new Depth($('#depth'), market, bus);
const alerts = new Alerts($('#pane-alerts'), market, bus, toast);
const size = new SizeCalc($('#pane-size'), market, bus);
new Board($('#board'), market, bus, (id) => pick(id));
new Tape($('#tape'), market, bus, (id) => pick(id));
new News($('#news'), market);
new Movers($('#pane-movers'), market, (id) => pick(id));
new FxTable($('#pane-fx'), market, bus);
const sessions = new Sessions($('#sessions'));
const backtest = new Backtest($('#bt'), $('#bt-curve'), market, bus, main);

/* ---- focus: the market on the chart you are working in ---------------------------- */
function pick(id, tf) {
  const m = market.get(id);
  if (!m) return toast('That market is not in the list yet. It appears once Kraken\u2019s market list has loaded.');
  active().show(id, tf || undefined);
  if (window.matchMedia('(max-width: 1180px)').matches) active().root.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
function refocus() {
  const id = active().id;
  state.focus = id;
  depth.show(id); alerts.show(id); size.show(id);
  active().drawLevels();                                         // makes the chart report its hour range to the dial again
  bus.emit('focus', id);
  title();
}
bus.on('chart', ({ key }) => { if (key === active().key) refocus(); });
bus.on('hour', (e) => { if (e.key === active().key) depth.setHour(e.id, e.range, e.why); });

/* ---- assistant: the chat panel on the right ------------------------------------------------ */
/** Find a market from typed text. strict: only on a confident match, so a stray word never opens a chart. */
function resolve(text, strict) {
  const m = market.resolve(text);
  if (!m || !strict) return m;
  const t = text.trim().toLowerCase(), tick = m.ticker.toLowerCase(), name = m.name.toLowerCase();
  return tick === t || name === t || (m.aliases || []).includes(t) || (t.length >= 3 && (name.startsWith(t) || tick.startsWith(t))) ? m : null;
}
const toolkit = makeTools({ market, bus, active, pick, cells: () => grid().charts(), arrange: (tiles) => grid().arrange(tiles),
  alerts, backtest, theme: (name) => look(name), tab: (name) => tab(name, true),
  workspace: (name) => { workspace(name); showAssistant(true); } });          // when the assistant changes workspace, it comes along
const assistant = new Assistant($('#ai'), { toolkit, resolve, close: () => showAssistant(false) });
/** Open or close the assistant in the current workspace. Each workspace remembers its own choice. */
function showAssistant(open, focus) {
  state.ai[state.ws] = open == null ? !state.ai[state.ws] : open;
  store.set('ai.open', state.ai);
  paintAssistant();
  if (state.ai[state.ws] && focus) assistant.focus();
}
function paintAssistant() {
  const on = !!state.ai[state.ws], b = $('#ai-btn');
  desk.dataset.ai = on ? '1' : '0';
  b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
}
$('#ai-btn').addEventListener('click', () => showAssistant(null, true));

/* ---- pinned markets: your own group at the top of the Markets panel ---------------------- */
function pin(id, want) {
  const pins = store.get('pins', []), has = pins.includes(id), m = market.get(id);
  if (!m || want === has) return;
  store.set('pins', has ? pins.filter((x) => x !== id) : [...pins, id].slice(-30));
  bus.emit('pins');
  toast(has ? m.ticker + ' unpinned.' : m.ticker + ' pinned to the top of Markets.');
}
bus.on('pin', (id) => pin(id));

/* ---- workspace: one chart with everything, or four charts ---------------------------- */
function workspace(name) {
  state.ws = name; store.set('ws', name);
  desk.dataset.ws = name;
  for (const b of $('#ws').children) { b.classList.toggle('on', b.dataset.ws === name); b.setAttribute('aria-pressed', b.dataset.ws === name); }
  if (name === 'grid') grid();
  paintAssistant();
  refocus();
  backtest.setActive(name === 'test');
}
for (const b of $('#ws').children) b.addEventListener('click', () => workspace(b.dataset.ws));

/* ---- tool tabs --------------------------------------------------------------------------- */
/* ---- workspaces: 'trade' (one chart and everything), 'grid' (four charts), 'test' (backtest) -- see workspace() above */
function tab(name, reveal) {
  state.tab = name; store.set('tab', name);
  for (const b of $('#tabs').children) { const on = b.dataset.tab === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; $('#pane-' + b.dataset.tab).hidden = !on; }
  if (reveal) { if (state.ws !== 'trade') workspace('trade'); $('#tab-' + name).focus(); $('#pane-' + name).scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
}
for (const b of $('#tabs').children) b.addEventListener('click', () => tab(b.dataset.tab));
$('#tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const all = [...$('#tabs').children], i = all.findIndex((b) => b.dataset.tab === state.tab), next = all[(i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
  tab(next.dataset.tab); next.focus();
});
bus.on('alerts', (n) => { $('#alert-count').textContent = n ? String(n) : ''; });

/* ---- command line ---------------------------------------------------------------------------- */
const help = $('#help');
new CommandLine($('#cmd'), $('#cmd-list'), $('#cmd-msg'), market, {
  pick,
  timeframe: (tf) => active().show(active().id, tf),
  workspace,
  source: (src) => { const c = active(); if (src === 'native' && !market.can(market.get(c.id)).candles) toast(market.get(c.id).name + ' has no candle feed here, so it stays on TradingView.'); else c.setSource(src); },
  tab: (name) => tab(name, true),
  help: () => help.showModal(),
  pin: (want) => pin(active().id, want),
  theme: (name) => look(name),
  status: () => openStatus(),
  alert: (id, op, level) => { const problem = alerts.add(id, op, level); if (!problem) tab('alerts'); return problem; },
  assistant: () => showAssistant(true, true),
  ask: (text) => { showAssistant(true); assistant.submit(text); },
});
$('#help-btn').addEventListener('click', () => help.showModal());
help.addEventListener('click', (e) => { if (e.target === help) help.close(); });       // a click on the backdrop closes it

/* ---- top bar: feed lights, clocks, page title -------------------------------------------------- */
const FEEDS = [['kraken', 'Kraken'], ['xaus', 'XAUS'], ['news', 'News']];
const WORD = { ok: 'live', wait: 'connecting', stale: 'degraded', down: 'offline' };
const DOWN = {
  kraken: 'Kraken\u2019s live feed is offline. Its markets keep their last price, tagged OLD, until it reconnects.',
  xaus: 'The xaus.com feed is not answering. Gold, silver, indices and the currency table keep their last values, tagged OLD, until it does.',
  news: WEB ? 'TradingView\u2019s headlines did not load. The rest of the terminal is not affected.' : 'Headlines did not load. The terminal tries again every few minutes.',
};
function feeds() {
  $('#feeds').replaceChildren(...FEEDS.map(([key, label]) => {
    const f = market.feeds[key];
    return h('span', { class: 'feed ' + f.state, title: label + ': ' + f.note + '. Click for the full report.' }, h('i', { 'aria-hidden': 'true' }), label, h('span', { class: 'sr' }, ' ' + WORD[f.state]));
  }));
}

/* ---- feed status report: what to look at, and what to copy, when a number is missing ---------- */
const statusBox = $('#status');
function statusText() {
  const lines = ['ATLAS//TERMINAL feed status, ' + new Date().toString(), 'Page: ' + location.href, 'Browser: ' + navigator.userAgent, ''];
  for (const r of market.report()) lines.push((r.ok === true ? 'OK      ' : r.ok === false ? 'FAILED  ' : 'WAITING ') + r.name + '  --  ' + r.note);
  return lines.join('\n');
}
function drawStatus() {
  $('#status-list').replaceChildren(...market.report().map((r) => h('div', { class: 'status-row ' + (r.ok === true ? 'ok' : r.ok === false ? 'bad' : 'wait') },
    h('span', { class: 'st num' }, r.ok === true ? 'OK' : r.ok === false ? 'FAILED' : 'WAITING'), h('span', { class: 'nm' }, r.name), h('span', { class: 'nt' }, r.note))));
}
let statusTimer = 0;
function openStatus() { drawStatus(); $('#status-copied').textContent = ''; statusBox.showModal(); clearInterval(statusTimer); statusTimer = setInterval(drawStatus, 2000); }
statusBox.addEventListener('close', () => clearInterval(statusTimer));
statusBox.addEventListener('click', (e) => { if (e.target === statusBox) statusBox.close(); });
$('#feeds').addEventListener('click', openStatus);
$('#status-copy').addEventListener('click', async () => {
  const text = statusText();
  try { await navigator.clipboard.writeText(text); $('#status-copied').textContent = 'Copied. Paste it into the chat.'; }
  catch (e) {                                                       // clipboard blocked: show the text so it can be selected by hand
    $('#status-list').replaceChildren(h('textarea', { class: 'status-raw', readonly: true, rows: '14' }, text));
    clearInterval(statusTimer); $('#status-copied').textContent = 'Copying was blocked. Select the text above and copy it.';
  }
});
bus.on('feed', (name) => {
  feeds();
  const f = market.feeds[name], label = FEEDS.find((x) => x[0] === name)[1];
  if (f.state === 'down' && state['down:' + name] !== true) { state['down:' + name] = true; toast(DOWN[name]); }
  if (f.state === 'ok' && state['down:' + name]) { state['down:' + name] = false; toast(label + ' is back.'); }
});

function clock() {
  const now = new Date();
  $('#clock').textContent = fmt.clock(now);
  $('#clock-utc').textContent = now.toISOString().slice(11, 16) + ' UTC';
  // the countdown to the next session opening or closing, written the way a launch clock is
  const ev = sessions.next(), box = $('#next');
  box.hidden = !ev;
  if (ev) {
    const s = Math.max(0, Math.round((ev.at - now) / 1000)), two = (n) => String(n).padStart(2, '0');
    $('#next-what').textContent = ev.name + (ev.opens ? ' opens' : ' closes');
    $('#next-t').textContent = 'T-' + two(Math.floor(s / 3600)) + ':' + two(Math.floor(s / 60) % 60) + ':' + two(s % 60);
  }
}

/* ---- theme ---------------------------------------------------------------------------------------- */
function look(name) {
  const want = name ? (THEMES.find((t) => t.id === name.toLowerCase() || t.name.toLowerCase() === name.toLowerCase()) || {}).id : nextTheme();
  if (!want) return 'There is no \u201c' + name + '\u201d look. Choose from: ' + THEMES.map((t) => t.id).join(', ') + '.';
  setTheme(want, bus);
  return '';
}
$('#theme-btn').addEventListener('click', () => look());
let titled = 0;
function title() {
  const m = market.get(state.focus), q = market.quote(state.focus);
  document.title = (m && q && q.last != null ? m.ticker + ' ' + fmt.price(q.last, m.dp) + (q.pct != null ? ' ' + fmt.pct(q.pct) : '') + ' \u00b7 ' : '') + 'ATLAS//TERMINAL';
  titled = Date.now();
}
bus.on('quote', (id) => { if (id === state.focus && Date.now() - titled > 1000) title(); });

/* ---- go ------------------------------------------------------------------------------------------- */
feeds(); clock(); setInterval(clock, 1000);
tab(state.tab);
workspace(state.ws);
market.start();

window.ATLAS = { market, bus, main, pick, TAGS, theme, backtest, statusText, assistant, toolkit, grid };                 // handy in the browser console

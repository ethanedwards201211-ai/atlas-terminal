/* ==========================================================================
   The assistant panel: a chat on the right that can read the chart on
   screen, open markets, and draw and write on the chart.

   Two things can answer, chosen in its Brain menu:
     Built-in   not an AI model: a set of requests it recognises (local.js)
                and fixed maths for reading candles (read.js). No setup, and
                nothing typed leaves this computer.
     AI model   a language model, if one is set up: Ollama on this computer,
                or your own API key in ai-settings.txt (model.js).
   Both act only through the tools in tools.js. Neither can place a trade.
   ========================================================================== */
import { h, store, WEB } from '../util.js';
import { respond } from '../assistant/local.js';
import { status, converse } from '../assistant/model.js';

const CHIPS = [['What can I do?', 'What can I do?'], ['Read chart', 'Read this chart'], ['Levels', 'Mark the levels'], ['Trend', 'Draw the trend'], ['Timeframes', 'Check all timeframes'], ['Undo', 'Undo'], ['Clear', 'Clear drawings']];      // [what the button says, what it sends]
const BUILTIN = { provider: 'builtin', label: 'Built-in (no AI model)' };

/** **bold** and `code` in a model's reply, built as real elements so nothing it writes is ever run as HTML. */
function inline(s) {
  const out = [], re = /\*\*(.+?)\*\*|`([^`]+)`/g; let last = 0, m;
  while ((m = re.exec(s))) { if (m.index > last) out.push(s.slice(last, m.index)); out.push(m[1] != null ? h('b', {}, m[1]) : h('code', {}, m[2])); last = re.lastIndex; }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
/** A model's reply as paragraphs and bullet lists. */
function rich(text) {
  const out = []; let list = null;
  for (const raw of String(text).replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    const item = line.match(/^(?:[-*\u2022]|\d+[.)])\s+(.*)$/);
    if (item) { if (!list) { list = h('ul', {}); out.push(list); } list.append(h('li', {}, inline(item[1]))); continue; }
    list = null;
    out.push(h('p', {}, inline(line.replace(/^#{1,6}\s+/, ''))));
  }
  return out;
}

export class Assistant {
  /** env: { toolkit (from makeTools), resolve(text, strict) -> market or null, close() } */
  constructor(root, env) {
    Object.assign(this, { root, env, history: [], busy: false, brain: BUILTIN, options: [BUILTIN], info: { providers: [] } });
    this.build();
    this.greet();
    this.refresh();
  }

  build() {
    const e = this.el = {
      sub: h('span', { class: 'p-sub' }),
      brainBtn: h('button', { type: 'button', class: 'tog', 'aria-expanded': 'false', title: 'Choose what answers: the built-in assistant or an AI model', onclick: () => this.toggleBrain() }, 'Brain'),
      brain: h('div', { class: 'ai-brain', hidden: true }),
      log: h('div', { class: 'ai-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation', tabindex: '0' }),
      input: h('textarea', { rows: '1', placeholder: 'Read, open or draw. Try: help', 'aria-label': 'Message the assistant', enterkeyhint: 'send', autocomplete: 'off' }),
      send: h('button', { type: 'submit', class: 'btn' }, 'Send'),
    };
    e.input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); this.submit(); } });
    e.input.addEventListener('input', () => this.fit());
    this.root.classList.add('ai');
    this.root.replaceChildren(
      h('header', { class: 'p-head' }, h('h2', {}, 'Assistant'), e.sub, e.brainBtn, h('button', { type: 'button', class: 'x', 'aria-label': 'Close the assistant', title: 'Close the assistant', onclick: () => this.env.close() }, '\u00d7')),
      e.brain, e.log,
      h('div', { class: 'ai-chips', role: 'group', 'aria-label': 'Quick requests' }, CHIPS.map(([label, say]) => h('button', { type: 'button', title: say, onclick: () => this.submit(say) }, label))),
      h('form', { class: 'ai-form', onsubmit: (ev) => { ev.preventDefault(); this.submit(); } }, e.input, e.send),
      h('p', { class: 'ai-foot' }, 'It reads and draws. It cannot place trades, and nothing it says is advice.'));
  }

  /* ---- messages ------------------------------------------------------------------ */
  add(who, nodes) { const el = h('div', { class: 'ai-msg ' + who }, nodes); this.el.log.append(el); this.scroll(); return el; }
  scroll() { this.el.log.scrollTop = this.el.log.scrollHeight; }
  fit() { const t = this.el.input; t.style.height = 'auto'; t.style.height = Math.min(96, t.scrollHeight + 2) + 'px'; }
  focus() { this.el.input.focus(); }
  /** Put an example in the message box for the user to change and send. */
  prefill(text) { const t = this.el.input; t.value = text; this.fit(); t.focus(); t.setSelectionRange(text.length, text.length); t.scrollIntoView({ block: 'nearest' }); }
  /** The parts of a reply (see local.js) as elements. */
  render(parts) {
    if (WEB) parts = parts.filter((p) => p.kind !== 'button').map((p) => (p.web ? { ...p, text: p.web } : p));       // no AI model to offer in the web edition
    return parts.map((p) => {
      if (p.kind === 'list') return h('ul', {}, p.items.map((i) => h('li', {}, i)));
      if (p.kind === 'button') {                                       // the built-in helper's "I didn't catch that": offer Claude if it is one click away, otherwise the set-up notes
        const claude = this.options.some((o) => o.where === 'plan');
        return h('p', {}, h('button', { type: 'button', class: 'btn' + (claude ? ' on' : ''), onclick: () => (claude ? this.useClaude(p.again) : (this.toggleBrain(true), this.el.brain.scrollIntoView({ block: 'nearest' }))) }, claude ? 'Ask Claude instead' : p.label));
      }
      if (p.kind === 'fine') return h('p', { class: 'fine' }, p.text);
      if (p.kind === 'menu') return h('div', { class: 'ai-menu' }, p.groups.map((g) => [h('h4', {}, g.title), h('div', { class: 'ai-menu-row' },      // examples to tap: most run straight away, the outlined ones go into the box to be changed first
        g.items.map(([say, fill]) => h('button', { type: 'button', class: fill ? 'fill' : null, title: fill ? 'Puts this in the message box, so you can change it first' : 'Runs this now', onclick: () => (fill ? this.prefill(say) : this.submit(say)) }, say)))]));
      if (p.kind === 'read') return h('dl', { class: 'ai-read' }, p.lines.map((l) => [l.label ? h('dt', {}, l.label) : null, h('dd', { class: l.label ? null : 'fine' }, l.text)]));
      return h('p', { class: p.kind === 'did' ? 'ai-did' : p.kind === 'error' ? 'ai-err' : null }, p.text);
    });
  }
  greet() {
    this.add('bot', [h('p', {}, 'I can read the chart on screen, open markets, draw and write on the chart, mark liquidity, breaks of structure, support, resistance and RSI, set price alerts, check several timeframes, compare markets and run a backtest.'), h('p', { class: 'fine' }, 'Tap \u201cWhat can I do?\u201d below for the full list, or type something like: open bitcoin 15m and mark the levels')]);
  }

  /** Send a message: typed, or passed in by a quick-request button. */
  async submit(given) {
    const text = String(given == null ? this.el.input.value : given).trim();
    if (!text || this.busy) return;
    if (given == null) { this.el.input.value = ''; this.fit(); }
    const mine = this.add('me', [h('p', {}, text)]);
    this.busy = true; this.paintBusy();
    const model = this.brain.provider !== 'builtin';
    const box = this.add('bot wait', [h('p', { class: 'ai-wait' }, !model ? 'Working\u2026' : this.brain.where === 'plan' ? 'Asking Claude\u2026 this takes a few seconds' : 'Thinking\u2026')]);
    let empty = true;
    const put = (nodes) => { if (empty) { box.replaceChildren(); box.classList.remove('wait'); empty = false; } box.append(...nodes); this.scroll(); };
    const builtin = async () => put(this.render((await respond(text, this.env.toolkit, this.env.resolve)).map((p) => (p.kind === 'button' ? { ...p, again: text } : p))));
    try {
      if (!model) await builtin();
      else {
        const before = this.history.length; let acted = false;
        this.history.push({ role: 'user', text });
        try {
          await converse(this.brain, this.history, this.env.toolkit, {
            text: (words) => put(rich(words)),
            tool: (call, r) => {
              acted = true;
              const line = r.ok ? r.did : r.error, lastLine = box.lastElementChild;
              if (line && !(lastLine && lastLine.textContent === line)) put(this.render([{ kind: r.ok ? 'did' : 'error', text: line }]));       // the same receipt twice in a row is shown once
            },
          });
        } catch (err) {
          this.history.length = before;                               // forget the broken exchange so the next message starts clean
          put(this.render([{ kind: 'error', text: 'The AI model did not answer. ' + err.message.replace(/[.\s]+$/, '') + '.' }]));
          // a model that can never work here (it cannot chat, cannot use tools, or is gone) is dropped, so every message is not an error
          if (/does not support|not found|no such model|404/i.test(err.message)) {
            const was = this.brain.model;
            this.brain = BUILTIN; store.set('ai.brain', { provider: 'builtin' }); this.paintBrain();
            put(this.render([{ kind: 'text', text: 'That is the provider saying ' + was + ' cannot be used for this, so I have switched back to the built-in assistant. Another model can be picked in the Brain menu.' }]));
          }
          if (!acted) { put(this.render([{ kind: 'text', text: 'The built-in assistant\u2019s answer instead:' }])); await builtin(); }
        }
      }
    } catch (err) {
      console.error(err);
      put(this.render([{ kind: 'error', text: 'Something went wrong on my side: ' + err.message + '.' }]));
    } finally {
      if (empty) box.remove();
      // a long answer is shown from its start, with the question above it, not from its last line
      const log = this.el.log;
      if (mine.offsetHeight + box.offsetHeight + 24 > log.clientHeight) log.scrollTop = mine.offsetTop - log.offsetTop - 8; else this.scroll();
      this.busy = false; this.paintBusy();
    }
  }
  paintBusy() { this.el.send.disabled = this.busy; this.root.classList.toggle('busy', this.busy); }

  /* ---- the Brain menu: what answers --------------------------------------------- */
  toggleBrain(open) {
    const e = this.el, show = open == null ? e.brain.hidden : open;
    e.brain.hidden = !show; e.brainBtn.classList.toggle('on', show); e.brainBtn.setAttribute('aria-expanded', String(show));
    if (show) this.refresh();
  }
  /** Ask the local server which AI models are available, and keep the saved choice if it still is. */
  async refresh(fresh) {
    try { this.info = await status(fresh); } catch (err) { this.info = { providers: [], error: err.message }; }
    this.options = [BUILTIN];
    for (const p of this.info.providers || []) if (p.ok) for (const m of p.models) this.options.push({ provider: p.id, model: m, where: p.where, name: p.name,
      label: p.where === 'plan' ? 'Claude ' + m.charAt(0).toUpperCase() + m.slice(1) + '  \u00b7  through Claude Code' : m + '  \u00b7  ' + (p.where === 'local' ? p.name + ', on this computer' : p.name) });
    const saved = store.get('ai.brain', null), same = (o, s) => o.provider === s.provider && (o.provider === 'builtin' || o.model === s.model);
    this.brain = (saved && this.options.find((o) => same(o, saved))) || BUILTIN;      // an AI model is only ever used once you have picked it here
    this.paintBrain();
    this.offer();
  }
  /** When Claude is one click away and not in use, say so once at the top of the chat, with the button. */
  offer() {
    const claude = this.options.find((o) => o.where === 'plan');
    if (this.offered) { this.offered.remove(); this.offered = null; }
    if (!claude || this.brain.provider !== 'builtin') return;
    this.offered = h('div', { class: 'ai-msg bot' },
      h('p', {}, 'Right now I\u2019m the built-in helper, which only follows set phrases. Claude Code is on this computer, so the real Claude can answer here instead and mark up the chart from plain English.'),
      h('p', { class: 'fine' }, 'It uses Claude Code\u2019s login and counts against your Claude plan. Your messages and the chart\u2019s numbers go to Anthropic. Replies take a few seconds.'),
      h('p', {}, h('button', { type: 'button', class: 'btn on', onclick: () => this.useClaude() }, 'Switch to Claude')));
    this.el.log.prepend(this.offered);
  }
  /** Switch to Claude through Claude Code, and optionally ask it the message the built-in helper could not answer. */
  useClaude(again) {
    const i = this.options.findIndex((o) => o.where === 'plan');
    if (i < 0) return this.toggleBrain(true);
    this.choose(i);
    if (this.offered) { this.offered.remove(); this.offered = null; }
    this.add('bot', [h('p', { class: 'ai-did' }, 'Switched to ' + this.options[i].label.replace(/\s+\u00b7\s+/, ', ') + '. The Brain menu switches back.')]);
    if (again) this.submit(again);
  }
  choose(i) { this.brain = this.options[i] || BUILTIN; store.set('ai.brain', { provider: this.brain.provider, model: this.brain.model }); this.history = []; this.paintBrain(); this.offer(); }
  paintBrain() {
    const e = this.el, b = this.brain, model = b.provider !== 'builtin';
    e.sub.textContent = model ? (b.where === 'plan' ? 'claude ' + b.model : b.model) : this.options.length > 1 ? 'built-in \u00b7 model ready' : 'built-in';
    e.sub.title = model ? 'Answers come from the AI model ' + b.model + ' (' + b.name + ').' : 'Answers come from the built-in assistant, not an AI model.' + (this.options.length > 1 ? ' An AI model is set up: choose it in the Brain menu.' : '');
    e.input.placeholder = model ? 'Ask anything about the chart' : 'Read, open or draw. Try: help';
    const about = !model ? 'Not an AI model. It follows a set of requests (type help for the list) and reads the chart with fixed maths. It runs inside this page: nothing you type leaves this ' + (WEB ? 'device' : 'computer') + '.'
      : b.where === 'plan' ? 'Claude itself, reached through the Claude Code app on this computer and the login it already has. No API key. Each message counts against your Claude plan\u2019s usage, and your messages and the chart\u2019s numbers go to Anthropic. Replies take a few seconds, because each one starts Claude Code in the background with all of its file and command tools switched off: here it can only read the chart numbers it is given and ask this panel to open or draw.'
      : b.where === 'local' ? 'An AI model running on this computer through Ollama. Free, and nothing leaves this computer. Smaller models can misread a request, so check what it did on the chart.'
        : 'An AI model at ' + b.name + ', using the key in ai-settings.txt. Your messages and the chart\u2019s numbers are sent to ' + b.name + ', and they charge your account for each message.';
    const notes = (this.info.providers || []).filter((p) => p.note && (p.id !== 'ollama' || p.running));       // "Ollama is not running" is the normal case, not a warning
    const select = h('select', { 'aria-label': 'What answers', onchange: (ev) => this.choose(+ev.target.value) }, this.options.map((o, i) => h('option', { value: String(i), selected: o === b }, o.label)));
    e.brain.replaceChildren(...[
      h('label', { class: 'field' }, 'Answers come from', select),
      h('p', {}, about),
      this.info.error ? h('p', { class: 'warn' }, 'Could not ask the local server which models are available: ' + this.info.error + '. The built-in assistant still works.') : null,
      notes.map((p) => h('p', { class: 'warn' }, p.name + ': ' + p.note)),
      this.options.length > 1 ? null : WEB ? h('p', {}, 'This is the web edition, so the built-in assistant is the only one here. Open conversation with an AI model, and having it find patterns, works in the copy of the terminal that runs on your own computer.') : [
        h('p', {}, 'To add an AI model for open conversation, do either of these, then press Check again:'),
        h('ol', {},
          h('li', {}, 'Free, on this computer: install Ollama from ollama.com and download a model that supports tools.'),
          h('li', {}, 'Your own API key: open ', h('code', {}, this.info.settings_file || 'ai-settings.txt'), ' in the atlas-terminal folder, paste the key after ', h('code', {}, 'ANTHROPIC_API_KEY='), ' or ', h('code', {}, 'OPENAI_API_KEY='), ', and save.')),
      ],
      WEB ? null : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'btn', onclick: async (ev) => { ev.target.disabled = true; await this.refresh(true); } }, 'Check again')),
    ].flat(Infinity).filter(Boolean));
  }
}

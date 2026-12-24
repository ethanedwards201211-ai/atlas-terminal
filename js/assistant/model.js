/* ==========================================================================
   The optional AI model. When one is set up (see ai-settings.txt), the
   assistant panel can hand a message to it instead of the built-in
   assistant. The model never touches the terminal directly: it asks for one
   of the tools in tools.js, the page runs that tool, and the result goes
   back to the model. That loop is converse() below.

   The page talks to the terminal's own local server (/api/ai/...), which
   holds any API key and passes the exchange on. A key never reaches the page.
   ========================================================================== */
import { getJson, WEB } from '../util.js';

const ROUNDS = 6;                 // tool round-trips allowed for one message
const KEEP = 24;                  // messages of history sent along each time

/** Which models are available: { providers: [{ id, name, where: 'local' | 'cloud', ok, models, note }], settings_file }. */
export const status = (fresh) => (WEB ? Promise.resolve({ providers: [], web: true })      // the web edition has no local server, so no AI model: the built-in assistant only
  : getJson('/api/ai/status' + (fresh ? '?fresh=1' : ''), 12000));

async function ask(body) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 180_000);
  try {
    const res = await fetch('/api/ai/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'The local server answered ' + res.status);
    return { text: typeof data.text === 'string' ? data.text : '', calls: Array.isArray(data.calls) ? data.calls.filter((c) => c && c.name) : [], final: data.final === true };
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'The model took longer than three minutes to answer' : err.message);
  } finally { clearTimeout(timer); }
}

/** What the model is told about its job. s: what is on the chart right now (tools.state()). context: the chart's reading and candles, as text. */
export function system(s, context) {
  return [
    'You are the assistant built into ATLAS//TERMINAL, a personal screen for watching markets. You help its one user read charts, open charts, and draw on them, using the tools you are given.',
    '',
    'On the chart right now: ' + s.market + ' (' + s.name + '), ' + s.timeframe + ' candles, ' + (s.chart_source === 'native' ? 'the terminal\u2019s own chart' : 'TradingView\u2019s chart, which you cannot read or draw on') + '. Data tag: ' + s.data_tag + (s.data_note ? ' (' + s.data_note + ')' : '') + '.' + (s.price != null ? ' Last price ' + s.price + '.' : ''),
    '',
    'Rules:',
    '- To do anything on the terminal, call a tool. Open markets with open_chart, draw with the draw tools, write with add_note. Do not say you have done something unless a tool result confirms it.',
    '- You can mark almost anything: levels, lines between two points, shaded zones, boxes around a stretch of candles, arrows on single candles, vertical lines, notes. To mark a pattern or a particular move, first find its times and prices with read_chart or get_candles, then draw with those exact values. Label what you draw in a few words.',
    '- Before describing or analysing a chart, call read_chart and use its numbers. Never state a price, level or indicator value that did not come from a tool result or the line above. If a tool fails, tell the user what it said.',
    '- Patterns: when asked to find, draw or mark a pattern (head and shoulders, double top, triangle, flag, channel and so on), work from the chart\u2019s turning points and draw it with draw_pattern (or draw_line for each side of a channel, wedge or triangle), labelling its points. Only draw a pattern whose points really fit its shape. If nothing clean is there, say so plainly and offer the nearest honest thing, such as marking the swings: never force one. Say in a sentence what the shape is, and that a pattern describes what the price has done, not what it will do.',
    '- Structure marks: for liquidity, breaks of structure (BOS and CHoCH), support and resistance, and RSI extremes or divergence, call mark_liquidity, mark_structure, mark_support_resistance and mark_rsi. They measure these from the candles and draw them, so use them instead of working the levels out yourself, and report what they return, including its caution. Liquidity here is inferred from untouched swing highs and lows: say that real orders cannot be seen. A break of structure, a sweep or a divergence is a description of what happened, never a signal.',
    '- Other tools: price alerts (set_alert, list_alerts, clear_alerts), one market read across timeframes (read_timeframes), markets side by side (compare_markets), the day\u2019s biggest movers (get_movers), which sessions are open (get_sessions), the chart\u2019s averages, hour lines and RSI panel (set_overlay), the look (set_theme) and the backtester (run_backtest). Report a backtest as what the rules did on past candles, pass on the caution that comes with its result, and never present it as a reason to trade.',
    '- Describe what the chart has done: direction, momentum, how much it is moving, where the price sits in its range, the levels it has turned at. Say how fresh the data is when the tag is anything other than LIVE.',
    '- Do not tell the user to buy, sell, hold, enter or exit, do not suggest position sizes, stops or targets for a trade, and do not predict where a price will go. If asked, say plainly that you don\u2019t give trading advice or forecasts, and offer to describe the chart instead.',
    '- Keep it short: a few plain sentences or a short list. British spelling. No headings, no tables.',
    '- The user may be new to this. Explain a term in a few words the first time you use it.',
    ...(context ? ['', 'You already have the chart on screen below, so you do not need read_chart for it: use these numbers directly, and draw with these exact times and prices. Call read_chart or get_candles only after opening a different chart, or to look further back.', '', context] : []),
  ].join('\n');
}

/** The newest stretch of history that starts on a user message, so a tool result is never sent without the call it answers. */
function recent(history) {
  let cut = Math.max(0, history.length - KEEP);
  while (cut < history.length && history[cut].role !== 'user') cut++;
  return history.slice(cut);
}

/**
 * Let the model answer the latest message in `history`, running whatever tools it asks for.
 * brain: { provider, model }.  toolkit: from makeTools().  hooks: { text(words), tool(call, result) } called as things happen.
 * history is added to in place, in the neutral shape the local server understands.
 */
export async function converse(brain, history, toolkit, hooks) {
  const tools = toolkit.list.map(({ name, description, parameters }) => ({ name, description, parameters }));
  for (let round = 0; round < ROUNDS; round++) {
    const res = await ask({ provider: brain.provider, model: brain.model, system: system(toolkit.state(), toolkit.context()), messages: recent(history), tools });
    if (!res.text && !res.calls.length) { hooks.text('The model sent back an empty answer. Try asking again, or pick another model in the Brain menu.'); return; }
    history.push({ role: 'assistant', text: res.text, calls: res.calls });
    if (res.text) hooks.text(res.text);
    if (!res.calls.length) return;
    for (const call of res.calls) {
      const r = await toolkit.run(call.name, call.args);
      hooks.tool(call, r);
      history.push({ role: 'tool', id: call.id, name: call.name, result: JSON.stringify({ ok: r.ok, ...(r.say ? { answer: r.say } : {}), ...(r.data && typeof r.data === 'object' ? r.data : { result: r.data }) }).slice(0, call.name === 'get_candles' ? 24000 : 7000) });
    }
    if (res.final) return;                                              // the model said it does not need to see the results: one round is enough
  }
  hooks.text('I stopped there: that needed more steps than I take in one go. Ask me to carry on.');
}

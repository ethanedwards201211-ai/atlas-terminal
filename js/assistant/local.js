/* ==========================================================================
   The built-in assistant. It is not an AI model: it recognises a set of
   plain-English requests, does them with the tools in tools.js, and words
   the chart read with read.js. It needs no key, no download and no internet
   beyond the terminal's own feeds, and nothing you type leaves this computer.

   plan(text) turns a message into steps; respond() carries them out.
   plan() is pure, so tests/local.test.mjs can check what each phrase means.

   To teach it a new phrase: add a rule to one() below that returns a step,
   and a case for that step in act().
   ========================================================================== */
import { describe } from './read.js';

/* ---- reading the words ----------------------------------------------------------- */
const TF_RULES = [
  ['15m', /\b15\s*-?\s*m(?:in(?:ute)?s?)?\b/i], ['5m', /\b5\s*-?\s*m(?:in(?:ute)?s?)?\b/i], ['1m', /\b1\s*-?\s*m(?:in(?:ute)?s?)?\b/i],
  ['4h', /\b4\s*-?\s*h(?:(?:ou)?rs?)?\b/i], ['1h', /\b(?:1\s*-?\s*h(?:(?:ou)?rs?)?|hourly|60\s*-?\s*m(?:in(?:ute)?s?)?)\b/i],
  ['1D', /\b(?:1\s*-?\s*d(?:ays?)?|daily)\b/i], ['1W', /\b(?:1\s*-?\s*w(?:(?:ee)?ks?)?|weekly)\b/i],
];
/** Pull a timeframe out of a sentence: "gold on the 15 minute chart" -> { tf: '15m', rest: 'gold' }. */
export function timeframe(text) {
  for (const [tf, re] of TF_RULES) {
    const m = text.match(re);
    if (m) return { tf, rest: (text.slice(0, m.index).replace(/\b(?:on|in|at|to|for)?\s*(?:the|a)?\s*$/i, ' ') + ' ' + text.slice(m.index + m[0].length).replace(/^\s*(?:time ?frame|chart|candles?|view|tf)\b/i, ' ')).replace(/\s+/g, ' ').trim() };
  }
  return { tf: null, rest: text.replace(/\s+/g, ' ').trim() };
}
/** Every timeframe in a sentence, in the order written: "gold on 15m, 1h, 4h and daily" -> { tfs: ['15m', '1h', '4h', '1D'], rest: 'gold' }. */
export function timeframes(text) {
  const hits = [];
  for (const [tf, re] of TF_RULES) { const g = new RegExp(re.source, 'gi'); let m; while ((m = g.exec(text))) hits.push({ tf, at: m.index, len: m[0].length }); }
  hits.sort((a, b) => a.at - b.at);
  let rest = text;
  for (const hit of [...hits].reverse()) rest = rest.slice(0, hit.at) + ' ' + rest.slice(hit.at + hit.len);
  return { tfs: [...new Set(hits.map((x) => x.tf))], rest: rest.replace(/\b(?:on|in|at|the|a|and|chart|charts|time ?frames?|candles?|tf)\b|[,&+]/gi, ' ').replace(/\s+/g, ' ').trim() };
}

/** Every price in a sentence: "48,000", "$3650.5", "48k". Digits inside a ticker (SP500, US30) are not prices. */
export function numbers(text) {
  const out = [], re = /(?<![\w.,])\$?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(k)?(?![\w]|\.\d)/gi;
  text = text.replace(/\b\d{1,2}:\d{2}\b/g, ' ').replace(/\b\d+(?:\.\d+)?\s?%/g, ' ');       // a clock time or a percentage is not a price
  let m; while ((m = re.exec(text))) { const v = parseFloat(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1); if (isFinite(v)) out.push(v); }
  return out;
}

const VERBS = 'draw|mark|write|note|add|put|analy[sz]e|read|clear|remove|delete|switch|open|show|label|tell|give|plot|shade|describe|summari[sz]e|undo|drop|load|go|change|what|how|highlight|wipe|erase';
/** Split "open bitcoin 15m and mark the levels" into its two requests. Words inside double quotes are left alone. */
export function clauses(text) {
  const kept = [], safe = String(text).replace(/["\u201c]([^"\u201d]*)["\u201d]/g, (_, q) => { kept.push(q); return '\u0001' + (kept.length - 1) + '\u0001'; });
  const split = new RegExp('\\s*(?:;|\\n|\\.(?=\\s+[A-Za-z])|\\bthen\\b|,\\s*(?:and\\s+)?(?:then\\s+)?(?=(?:' + VERBS + ')\\b)|\\s+and\\s+(?:then\\s+)?(?=(?:' + VERBS + ')\\b))\\s*', 'i');
  return safe.split(split).map((c) => c.replace(/\u0001(\d+)\u0001/g, (_, i) => '"' + kept[+i] + '"').trim().replace(/^(?:and|also|please)\s+/i, '')).filter(Boolean);
}

const ADVICE = /\b(should|shall|would|do|can|could) (i|we|you)\b.*\b(buy|sell|short|long|invest|get in|get out|enter|exit|hold|take profit)\b|\bis (it|this|now) (a )?(good|bad|right|great) (time|idea|moment|buy|sell|entry)\b|\b(buy|sell) or (sell|buy|hold)\b|\bwill (it|this|the price|gold|bitcoin|btc|eth|\w+) (go|rise|fall|drop|pump|dump|crash|moon|hit|reach|break|recover|keep)\b|\b(predict\w*|forecast|price target|where (is|will) (it|this|the price) (going|go|be|headed))\b|\b(good|worth) (buy|investment|investing)\b|\bwhat should i (do|buy|sell|trade)\b/i;
const STRONG = /\b(draw|mark|plot|add|put|place|set|drop)\b/i;                       // verbs that mean "put something on the chart"
const SHOWY = /\b(draw|mark|plot|add|put|place|show|highlight|find|give me)\b/i;
const LEVEL_NOUN = /\b(lines?|levels?|support|resistance|target|stop|entry|horizontal)\b/i;
const FILLER = /\b(the|a|an|charts?|of|for|on|please|markets?|graph|candles?|time ?frame|up|screen|to|me|my|in|at|view|now|quickly|chart's|and then)\b/gi;
const OPEN = /^(?:can you\s+|could you\s+|please\s+)*(?:open|show|load|chart|display|pull up|bring up|go to|switch to|change to|take me to|give me|let me see|let's see|lets see|put|view|see|look at|watch|flip to)\b\s*/i;
const quoted = (s) => (s.match(/["\u201c]([^"\u201d]+)["\u201d]/) || [])[1];
const tidy = (s) => String(s || '').replace(/^[\s"'\u201c\u2018:,\-]+|[\s"'\u201d\u2019.,!]+$/g, '').replace(/\s+/g, ' ');

/** What one request means, as steps. resolve(text, strict) finds a market: strict means "only on a confident match". */
function one(raw, resolve) {
  const lc = raw.toLowerCase().replace(/[?!.]+$/, '').trim();
  if (!lc) return [];
  if (ADVICE.test(lc)) return [{ do: 'advice' }];
  if (/^(help|commands?|menu|what can you do|what do you do|what are you|who are you|how do (i|you) (use|work))\b/.test(lc) || lc === '?') return [{ do: 'help' }];
  if (/^(hi|hello|hey|yo|sup|hiya|morning|afternoon|evening)\b/.test(lc) && lc.length < 16) return [{ do: 'hello' }];
  if (/^(thanks|thank you|cheers|nice|great|ok|okay|cool|perfect|ta|good)\b/.test(lc) && lc.length < 24) return [{ do: 'thanks' }];

  if (/\b(undo|(remove|delete|clear|erase) (the |that |my )?last|take (that|it) (off|back))\b/.test(lc)) return [{ do: 'clear', last: true }];
  if (/\b(clear|remove|delete|wipe|erase|get rid of|take off)\b/.test(lc) && /\b(drawings?|lines?|levels?|notes?|zones?|marks?|markings?|everything|all|chart|them|it|annotations?)\b/.test(lc)) return [{ do: 'clear' }];

  const ws = lc.match(/^(?:go to |open |show |switch to |use )?(?:the )?(grid|back ?test(?:er|ing)?|trade)(?: view| workspace| mode| screen)?$/);
  if (ws) return [{ do: 'view', workspace: ws[1].startsWith('back') ? 'backtest' : ws[1] }];
  if (/^(?:(?:switch|change|go|flip) to |use |show )?(?:the )?(?:trading ?view|tv)(?: chart| view)?$/.test(lc)) return [{ do: 'view', source: 'tradingview' }];
  if (/^(?:(?:switch|change|go|flip) (?:back )?to |use |show )?(?:the )?native(?: chart| candles| view)?$/.test(lc)) return [{ do: 'view', source: 'native' }];

  // one market on several timeframes: "gold on 15m, 1h, 4h and daily" fills the grid
  const many = timeframes(raw.replace(OPEN, ''));
  if (many.tfs.length >= 2) {
    const name = tidy(many.rest.replace(FILLER, ' ').replace(/\b(grid|side by side|tiles?|all|put|make|set|with|then|it)\b/gi, ' '));
    if (name && resolve(name, false)) return [{ do: 'grid', markets: many.tfs.map(() => name), tfs: many.tfs }];
    if (!name) return [{ do: 'grid', markets: many.tfs.map(() => ''), tfs: many.tfs }];
  }

  // colour ("in blue") comes out first, so it is never mistaken for a label
  const color = (lc.match(/\b(?:in|using|with)\s+(yellow|white|blue|green|red|purple)\b/) || [])[1];
  const plain = raw.replace(/\b(?:in|using|with)\s+(?:yellow|white|blue|green|red|purple)\b/i, ' ');

  const note = plain.match(/^(?:can you\s+|could you\s+|please\s+)*(?:write|note|annotate|type|jot)\b\s*(?:down\s+)?(?:a note\s+)?(?:that says|saying|:)?\s*(.*)$/i)
    || plain.match(/^(?:can you\s+|could you\s+|please\s+)*(?:add|put|drop|leave|pin|stick|make)\s+(?:a\s+|the\s+)?(?:note|label|text|comment|words?)\b\s*(?:that says|saying|:|of|with)?\s*(.*)$/i);
  if (note) {
    let body = note[1], price = null;
    const q = quoted(body);
    const at = body.match(/\b(?:at|@)\s*\$?\s?(\d[\d,]*(?:\.\d+)?k?)\s*[:,\-]?\s*/i);
    if (at) { price = numbers(at[1])[0]; body = body.replace(at[0], ' '); }
    const text = tidy((q || body).replace(/\b(?:on|to|onto) (?:the|this|my) chart\b/gi, ' ').replace(/\b(?:here|there|please)\s*$/i, ' '));
    if (!text) return [{ do: 'say', text: 'What should it say? For example: write "watch this" at 3650' }];
    return [{ do: 'note', text, price: price == null ? null : price, color }];
  }

  // From here on, what a request means is judged from the words before its label: "line at 3615 called top of the box"
  // is a line, whatever the label says. Quoted words and the timeframe are set aside for the same reason.
  const cut = plain.search(/\b(?:called|named|labell?ed|saying)\b/i);
  const { tf, rest: noTf } = timeframe((cut > 0 ? plain.slice(0, cut) : plain).replace(/["\u201c][^"\u201d]*["\u201d]/g, ' '));
  const nums = numbers(noTf), head = noTf.toLowerCase();

  // patterns need a model that can judge the shape of the chart: the built-in helper says so instead of guessing
  if (/\b(patterns?|head (and|&|n) shoulders|double (top|bottom)|triple (top|bottom)|triangles?|wedges?|flags?|pennants?|channels?|cup and handle|abcd|harmonics?|elliott|waves?)\b/.test(head)) return [{ do: 'needs_model', what: 'patterns' }];

  if (/\b(zone|band|box|shade|area)\b/.test(head) || (/\bbetween\b/.test(head) && SHOWY.test(head))) {
    if (nums.length < 2) return [{ do: 'say', text: 'A zone needs two prices. For example: zone 3600 to 3620' }];
    return [{ do: 'zone', low: Math.min(nums[0], nums[1]), high: Math.max(nums[0], nums[1]), label: label(plain, lc), color }];
  }

  if (/^(?:can you\s+|could you\s+|please\s+)*(?:mark (?:it|them|that|this|the chart) up|mark[- ]?up(?: (?:it|this|the chart))?|annotate(?: (?:it|this|the chart))?)$/.test(lc)) return [{ do: 'markup' }];
  if (/\bfib(?:onacci|s)?\b/.test(head)) return [{ do: 'fib', low: nums.length >= 2 ? Math.min(nums[0], nums[1]) : null, high: nums.length >= 2 ? Math.max(nums[0], nums[1]) : null }];
  if (/\bvertical\b/.test(head)) {
    const clock = plain.match(/\b(\d{1,2}):(\d{2})\b/);
    return [{ do: 'vline', hour: clock ? +clock[1] : null, minute: clock ? +clock[2] : null, label: label(plain, lc), color }];
  }
  // a day's levels: "mark yesterday's high and low", "today's open"
  const day = head.match(/\b(yesterday|previous day|prior day|today)(?:'s|\u2019s|s)?\s+(?:open|high|low|close|range|levels?)\b/) || head.match(/\b(?:open|high|low|close|range|levels?)\s+(?:of|from|for)\s+(yesterday|today)\b/) || (SHOWY.test(head) && head.match(/\b(yesterday|previous day|prior day)\b/));
  if (day && !nums.length) {
    const parts = ['open', 'high', 'low', 'close'].filter((w) => new RegExp('\\b' + w + 's?\\b').test(head.replace(/^(?:open|show)\b/, '')));
    return [{ do: 'day', day: day[1] === 'today' ? 'today' : 'yesterday', parts: parts.length ? parts : ['high', 'low'] }];
  }
  if (SHOWY.test(head) && /\b(mid ?point|middle|half ?way)\b/.test(head) && !nums.length) return [{ do: 'mid' }];
  const most = (SHOWY.test(head) || /\bwhere\b/.test(head)) && head.match(/\b(highest|lowest|biggest|largest)\b/);
  if (most && !nums.length) return [{ do: 'extreme', which: most[1] === 'highest' ? 'high' : most[1] === 'lowest' ? 'low' : 'big' }];
  if (SHOWY.test(head) && /\b(swings?|turning points?|peaks?|dips?|troughs?|pivots?|highs and lows|tops and bottoms)\b/.test(head) && !nums.length) return [{ do: 'swings' }];
  if (SHOWY.test(head) && /\b(levels|support and resistance|s\/r|supports?|resistances?)\b/.test(head) && !nums.length) return [{ do: 'marklevels' }];
  if (/\btrend ?lines?\b/.test(head) || (SHOWY.test(head) && /\btrend\b/.test(head))) return [{ do: 'trend' }];
  if (STRONG.test(head) && /\b(highs?|lows?|top|bottom)\b/.test(head) && !nums.length) return [{ do: 'hilo', high: /\b(highs?|top)\b/.test(head), low: /\b(lows?|bottom)\b/.test(head) }];

  // a level: a mark-it verb or a word like "line" or "support", somewhere to put it, and a price (or "here")
  const here = /\b(current|last|latest|this|the) price\b|\bhere\b|\bwhere (it|the price) is\b|\bprice now\b/.test(head);
  const placed = LEVEL_NOUN.test(head) || /(?:\bat\b|@)/.test(head) || /^(?:please\s+)?mark\b/.test(head);
  if ((STRONG.test(head) || LEVEL_NOUN.test(head)) && placed && (nums.length || here) && !/^(open|load|chart)\b/.test(head)) {
    const text = label(plain, lc);
    return (nums.length ? nums : [null]).map((price) => ({ do: 'level', price, label: text, color }));
  }

  if (/\b(price|quote|how much|worth|trading at)\b/.test(lc) && !/\bprice action\b/.test(lc)) {
    const name = tidy(noTf.replace(/\b(what(?:'s| is)?|whats|price|quote|how much|is|are|worth|trading|at|of|for|the|a|current|latest|right now|now|today|give me|tell me|show me|get|costs?|does|cost)\b/gi, ' '));
    return [{ do: 'quote', market: name && resolve(name, false) ? name : '' }];
  }

  const READ = /\b(analy[sz]e|analy[sz]ing|analysis|read|reading|describe|summar(?:y|ise|ize)|overview|break ?down|run ?down|technicals?|trend(?:ing)?|momentum|rsi|volatil\w*|levels?|support|resistance|range|explain|what(?:'s| is| do| can| does|s)\b.*\b(?:see|think|happening|going on|look(?:ing|s)?|doing|show(?:ing)?|say(?:ing)?|tell)|how(?:'s| is| does|s)\b.*\b(?:look(?:ing|s)?|doing)|thoughts)\b/i;
  if (READ.test(lc)) {
    const draw = /\b(mark (it|them|that|this) up|mark[- ]?up|and (draw|mark)|with (the )?(levels|lines|drawings)|annotate|draw (it|them|that))\b/.test(lc);
    const name = tidy(noTf.replace(READ, ' ').replace(/\b(mark (?:it|them|that|this) up|mark[- ]?up|with (?:the )?(?:levels|lines|drawings)|annotate|draw (?:it|them|that)|can you|could you|please|what|whats|how|hows|is|are|do|does|you|i|this|that|it|its|there|give|tell|show|about|your|quick|full|run|some|any|like|and|then|here|right|for|me|my|the|a|an|chart|of|on|in|at|to)\b/gi, ' '));
    const steps = [];
    if (name && resolve(name, true)) steps.push({ do: 'open', market: name, tf }); else if (tf) steps.push({ do: 'open', market: '', tf });
    steps.push({ do: 'read', draw });
    return steps;
  }

  const verb = raw.match(OPEN);
  const { tf: tf2, rest } = timeframe((verb ? plain.slice(verb[0].length) : plain).replace(FILLER, ' ').replace(/\s+/g, ' ').trim());
  const names = rest.split(/\s*(?:,|\+|\band\b|\bvs\.?\b|\bversus\b|\bnext to\b|\bbeside\b|\balongside\b|\bwith\b)\s*/i).map(tidy).filter(Boolean);
  if (!names.length && tf2) return [{ do: 'open', market: '', tf: tf2 }];
  if (names.length && (verb || names.join(' ').split(' ').length <= 4)) {
    const hits = names.filter((n) => resolve(n, !verb));
    if (hits.length >= 2) return [{ do: 'grid', markets: hits, tf: tf2 }];
    if (hits.length === 1 && names.length === 1) return [{ do: 'open', market: hits[0], tf: tf2 }];
    if (verb) return [{ do: 'nomatch', text: names.filter((n) => !hits.includes(n)).join(', ') }];
  }
  return [{ do: 'unknown' }];
}
/** The label in "…at 3650 called range top", or a role word like support. */
function label(plain, lc) {
  const q = quoted(plain);
  if (q) return tidy(q);
  const m = plain.match(/\b(?:called|named|labell?ed|label(?:\s+it)?|saying|marked)\s+(.+?)\s*$/i) || plain.match(/\bas\s+(?!\$?\d)(.+?)\s*$/i);
  if (m) return tidy(m[1]);
  for (const w of ['support', 'resistance', 'target', 'stop', 'entry']) if (new RegExp('\\b' + w + '\\b').test(lc)) return w;
  return '';
}

/** A message as a list of steps. */
export function plan(text, resolve) {
  const steps = [];
  for (const c of clauses(text)) steps.push(...one(c, resolve));
  return steps.length ? steps : [{ do: 'unknown' }];
}

/* ---- carrying the steps out ---------------------------------------------------------- */
export const HELP = [
  'Read the chart: \u201cread this chart\u201d, \u201cwhat\u2019s the trend\u201d, \u201canalyse bitcoin 1h\u201d',
  'Open charts: \u201copen gold 15m\u201d, \u201cshow tesla\u201d, \u201copen gold and bitcoin\u201d (side by side), \u201cgold on 15m, 1h, 4h and daily\u201d (the grid), \u201cdaily\u201d',
  'Draw: \u201cline at 3650 called target\u201d, \u201cmark the levels\u201d, \u201cdraw the trend\u201d, \u201czone 3600 to 3620\u201d, \u201cmark the high and low\u201d',
  'Mark: \u201cmark the swings\u201d, \u201cmark the highest point\u201d, \u201cmark the biggest candle\u201d, \u201cmark yesterday\u2019s high and low\u201d, \u201ctoday\u2019s open\u201d, \u201cdraw fib\u201d, \u201cmark the middle\u201d, \u201cvertical line at 14:00\u201d',
  'Write: \u201cwrite "watch this" at 3650\u201d, \u201cadd a note saying breakout\u201d',
  'Tidy: \u201cundo\u201d, \u201cclear drawings\u201d',
  'Prices: \u201cprice of silver\u201d',
];
const part = (r) => (r.ok ? [r.did && { kind: 'did', text: r.did }, r.say && { kind: 'text', text: r.say }] : [{ kind: 'error', text: r.error }]).filter(Boolean);

async function act(s, tools) {
  switch (s.do) {
    case 'advice': return [{ kind: 'text', text: 'I don\u2019t make buy or sell calls, and I don\u2019t predict prices: nobody can do that reliably, and I\u2019m a chart reader, not an adviser. What I can do is tell you what this chart has done so far (direction, momentum, the levels it has turned at), so the decision stays yours. Say \u201cread this chart\u201d.' }];
    case 'help': return [{ kind: 'text', text: 'Things I understand:' }, { kind: 'list', items: HELP }, { kind: 'text', text: 'You can chain them: \u201copen bitcoin 15m and mark the levels\u201d. Option-click the chart to drop a level yourself.' }];
    case 'hello': return [{ kind: 'text', text: 'Hello. Ask me to read the chart, open a market, or draw on it. Type help for the full list.' }];
    case 'thanks': return [{ kind: 'text', text: 'Any time.' }];
    case 'say': return [{ kind: 'text', text: s.text }];
    case 'clear': return part(await tools.run('clear_drawings', { last_only: !!s.last }));
    case 'view': return part(await tools.run('set_view', { workspace: s.workspace, chart_source: s.source }));
    case 'zone': return part(await tools.run('draw_zone', { low: s.low, high: s.high, label: s.label, color: s.color }));
    case 'note': return part(await tools.run('add_note', { text: s.text, price: s.price == null ? undefined : s.price, color: s.color }));
    case 'marklevels': return part(await tools.run('mark_levels'));
    case 'swings': return part(await tools.run('mark_swings'));
    case 'fib': return part(await tools.run('draw_fibonacci', s.low == null ? {} : { low: s.low, high: s.high }));
    case 'day': return part(await tools.run('mark_day_levels', { day: s.day, parts: s.parts }));
    case 'vline': {
      let time;
      if (s.hour != null) { const d = new Date(); d.setHours(s.hour, s.minute, 0, 0); time = Math.floor(d.getTime() / 1000); }      // that time today, on this computer's clock
      return part(await tools.run('draw_vertical', { time, label: s.label, color: s.color }));
    }
    case 'mid': {
      const v = tools.look();
      if (v.error) return [{ kind: 'error', text: v.error }];
      if (!v.r.ok) return [{ kind: 'error', text: 'I can\u2019t find the middle yet: ' + v.r.why + '.' }];
      return part(await tools.run('draw_level', { price: (v.r.range.high + v.r.range.low) / 2, label: 'middle of the chart' }));
    }
    case 'extreme': {
      const v = tools.look();
      if (v.error) return [{ kind: 'error', text: v.error }];
      if (!v.r.ok) return [{ kind: 'error', text: 'I can\u2019t find that yet: ' + v.r.why + '.' }];
      if (s.which === 'high') return part(await tools.run('mark_candle', { time: v.r.range.highTime, side: 'high', label: 'highest' }));
      if (s.which === 'low') return part(await tools.run('mark_candle', { time: v.r.range.lowTime, side: 'low', label: 'lowest' }));
      let big = null; for (const b of tools.bars()) if (!big || b.high - b.low > big.high - big.low) big = b;
      return part(await tools.run('mark_candle', { time: big.time, side: 'high', label: 'biggest candle' }));
    }
    case 'trend': return part(await tools.run('draw_trend'));
    case 'markup': { const out = part(await tools.run('mark_levels')), t = await tools.run('draw_trend'); if (t.ok) out.push(...part(t)); return out; }       // levels, plus the trend line when the chart has one
    case 'open': return part(await tools.run('open_chart', { market: s.market || undefined, timeframe: s.tf || undefined }));
    case 'grid': {
      const current = tools.state().market;                          // "15m, 1h, 4h and daily" with no market named means the one on screen
      return part(await tools.run('open_grid', { tiles: s.markets.map((m, i) => ({ market: m || current, timeframe: (s.tfs ? s.tfs[i] : s.tf) || undefined })) }));
    }
    case 'needs_model': return [{ kind: 'text', text: 'Finding and drawing ' + s.what + ' takes a model that can judge the shape of the chart, and I\u2019m the built-in helper: I only follow set requests. Claude can do it.', web: 'Finding and drawing ' + s.what + ' takes an AI model that can judge the shape of the chart. This web edition has the built-in helper only: the copy of the terminal that runs on your own computer can use Claude for it.' }, { kind: 'button', label: 'How to connect one', run: 'brain' }];
    case 'quote': return part(await tools.run('get_quote', { market: s.market || undefined }));
    case 'nomatch': return [{ kind: 'error', text: 'No market here matches \u201c' + s.text + '\u201d. Try its ticker, or a name like gold, bitcoin or apple. The command line at the top suggests names as you type.' }];
    case 'level': {
      let price = s.price, text = s.label;
      if (price == null) { const v = tools.look(); if (v.error) return [{ kind: 'error', text: v.error }]; if (!v.r.ok) return [{ kind: 'error', text: 'There is no price on the chart to mark yet.' }]; price = v.r.last; text = text || 'price now'; }
      return part(await tools.run('draw_level', { price, label: text, color: s.color }));
    }
    case 'hilo': {
      const v = tools.look();
      if (v.error) return [{ kind: 'error', text: v.error }];
      if (!v.r.ok) return [{ kind: 'error', text: 'I can\u2019t find the high and low yet: ' + v.r.why + '.' }];
      const out = [];
      if (s.high || !s.low) out.push(...part(await tools.run('draw_level', { price: v.r.range.high, label: 'chart high' })));
      if (s.low || !s.high) out.push(...part(await tools.run('draw_level', { price: v.r.range.low, label: 'chart low' })));
      return out;
    }
    case 'read': {
      const r = await tools.run('read_chart');
      if (!r.ok) return [{ kind: 'error', text: r.error }];
      const out = [{ kind: 'read', lines: describe(r.read.r, r.read.ctx) }];
      if (s.draw) out.push(...await act({ do: 'markup' }, tools));
      return out;
    }
    default: return [{ kind: 'text', text: 'I didn\u2019t catch that. I\u2019m the built-in helper, not an AI model: I follow set requests like these.' }, { kind: 'list', items: HELP.slice(0, 5) }, { kind: 'text', text: 'To ask anything in your own words, the panel needs a real AI model connected.', web: 'This web edition has the built-in helper only. Asking in your own words needs an AI model, which works in the copy that runs on your own computer.' }, { kind: 'button', label: 'How to connect one', run: 'brain' }];
  }
}

/** Answer a message with the built-in assistant. Returns the parts of the reply, in order. */
export async function respond(text, tools, resolve) {
  const out = [];
  for (const step of plan(text, resolve)) out.push(...await act(step, tools));
  return out;
}

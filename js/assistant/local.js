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

const VERBS = 'draw|mark|write|note|add|put|analy[sz]e|read|clear|remove|delete|switch|open|show|label|tell|give|plot|shade|describe|summari[sz]e|undo|drop|load|go|change|what|how|highlight|wipe|erase|compare|check|alert|hide|run|back ?test|test|explain|set|turn';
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

/* ---- plain-English meanings of the words the terminal uses ------------------------------ */
export const GLOSSARY = [
  { key: 'divergence', names: /\b(?:rsi )?divergences?\b/, text: 'A divergence is the price and RSI disagreeing: the price makes a higher high while RSI makes a lower one, or a lower low while RSI makes a higher one. It means the latest push had less behind it than the one before. \u201cMark RSI\u201d draws the latest one when the chart has one. Plenty of divergences come to nothing.' },
  { key: 'rsi', names: /\b(?:rsi|relative strength(?: index)?|overbought|oversold)\b/, text: 'RSI (relative strength index) is a 0 to 100 gauge of recent gains against recent losses, over 14 candles here. Above 70 means the last stretch was mostly gains, below 30 mostly losses, and around 50 is even. It describes what has just happened, not what comes next.' },
  { key: 'atr', names: /\b(?:atr|average true range|typical candle)\b/, text: 'ATR (average true range) is the size of a typical candle lately, wicks included, averaged over 14 candles. It tells you how much this market normally moves in one candle of the timeframe you are on.' },
  { key: 'average', names: /\b(?:moving averages?|ma ?20|ma ?50|sma|ema|averages?)\b/, text: 'A moving average is the average closing price of the last so-many candles, redrawn every candle, so it smooths the wiggles into a line. The chart shows two: the last 20 candles (brighter) and the last 50 (fainter). Price above both means recent closes have been higher than earlier ones.' },
  { key: 'trendline', names: /\btrend ?lines?\b/, text: 'A trend line is a straight line drawn through a run of higher lows (in a rise) or lower highs (in a fall). It shows the slope the price has been keeping to. \u201cDraw the trend\u201d adds one when the chart has a clean one.' },
  { key: 'fib', names: /\b(?:fib(?:onacci|s)?(?: (?:levels?|retracements?))?|retracements?)\b/, text: 'Fibonacci levels split a move, from its low to its high, at set fractions: 23.6%, 38.2%, 50%, 61.8% and 78.6%. Traders watch them as places a pullback might pause. \u201cDraw fib\u201d puts them on the chart\u2019s range. They are a convention, not a law.' },
  { key: 'liquidity', names: /\b(?:(?:buy|sell)[- ]side liquidity|liquidity(?: (?:pools?|sweeps?|grabs?|levels?))?|bsl|ssl|stop hunts?|sweeps?|equal (?:highs|lows))\b/, text: 'In chart trading, liquidity means the places where a lot of orders are likely to be waiting: just above earlier highs and just below earlier lows, where traders tend to leave their stops. Equal highs or equal lows gather more of them. A sweep is a wick that pokes through such a level and closes back. \u201cMark liquidity\u201d draws the highs and lows this chart has not traded back through. It is worked out from the candles: the terminal cannot see real orders.' },
  { key: 'structure', names: /\b(?:breaks? of (?:market )?structure|bos|cho ?ch|change of character|market structure|structure)\b/, text: 'Market structure is the run of swing highs and swing lows. A break of structure (BOS) is a candle closing beyond the latest swing high or low, the same way as the break before it. A change of character (CHoCH) is the first such close the other way. \u201cMark break of structure\u201d draws the latest ones. They record what the price has done, not what it does next.' },
  { key: 'levels', names: /\b(?:support(?: and resistance)?|resistance|s\/r|levels?)\b/, text: 'Support and resistance are prices where the market has turned around before. Support sits below the price, where falls have stopped; resistance sits above, where rises have stopped. \u201cMark the levels\u201d draws the ones this chart has turned at most. They are a record of the past, not a promise.' },
  { key: 'candle', names: /\b(?:candles?(?:sticks?)?|wicks?|bod(?:y|ies))\b/, text: 'Each candle is one slice of time (15 minutes on a 15m chart). The thick body runs from the price it opened at to the price it closed at: green when it closed higher, red when lower. The thin wicks reach to the highest and lowest prices touched in that slice.' },
  { key: 'timeframe', names: /\btime ?frames?\b/, text: 'The timeframe is how much time each candle covers: 1m, 5m, 15m, 1h, 4h, a day or a week. Short ones show detail and noise; long ones show the bigger picture. \u201cCheck all timeframes\u201d reads several at once.' },
  { key: 'swing', names: /\b(?:swings?|pivots?|turning points?)\b/, text: 'A swing, or turning point, is a candle whose high is higher (or low is lower) than the few candles either side of it: a small peak or dip. Levels, trend lines and patterns are all built from them.' },
  { key: 'spread', names: /\b(?:spread|bid(?: and ask)?|ask)\b/, text: 'The bid is the best price a buyer is offering, the ask is the best price a seller wants, and the spread is the gap between them. A wide spread means a thin market, where the last price is a rougher guide. The terminal tags those WIDE.' },
  { key: 'backtest', names: /\bback ?test(?:ing|er|s)?\b/, text: 'A backtest replays a fixed set of rules over past candles and adds up the trades they would have made. It shows how a rule behaves, and it is easy to fool yourself with: a few trades prove little, and settings tuned to the past rarely hold up. \u201cRun a backtest\u201d does one on this chart.' },
  { key: 'drawdown', names: /\b(?:draw ?downs?|deepest fall)\b/, text: 'Drawdown is the biggest fall from a high point to a later low, in percent. In a backtest it is the worst losing stretch the rules went through: what you would have had to sit through.' },
  { key: 'breakout', names: /\bbreak ?outs?\b/, text: 'A breakout is the price moving beyond a level that had been holding it, such as the high of a range. Some carry on; many fall back inside. The hour high and low lines on the chart show the last hour\u2019s range.' },
  { key: 'volatility', names: /\bvolatil\w*\b/, text: 'Volatility is how much the price moves around. The terminal measures it as the size of a typical candle (ATR) and says whether that is quiet, normal or busy against this chart\u2019s own recent habit.' },
  { key: 'momentum', names: /\bmomentum\b/, text: 'Momentum is how one-sided the recent candles have been. The terminal reads it from RSI: mostly gains lately, mostly losses, or about even.' },
  { key: 'volume', names: /\bvolume\b/, text: 'Volume is how much was traded in a candle. A move on unusually high volume had more trading behind it than one on low volume. Only markets that report volume show it.' },
  { key: 'zone', names: /\bzones?\b/, text: 'A zone is a shaded band between two prices, for when an area matters more than one exact line. \u201cZone 3600 to 3620\u201d draws one.' },
  { key: 'tags', names: /\b(?:tags?|live|delayed|30s|token(?:i[sz]ed)?|ref|chart[- ]only|old|off|wide|wait)\b/, text: 'The tag beside a price says where it comes from and how fresh it is. LIVE means tick by tick from Kraken. 30S means gold and silver spot, refreshed every 30 seconds. DELAYED means a candle feed that runs behind the market by an amount the source does not state. TOKEN means a share or gold in tokenised form on Kraken, which can sit away from the real thing. REF means a reference rate. CHART means there is no number feed, only TradingView\u2019s chart. OLD, OFF and WAIT mean a feed has gone stale, is not answering, or has not answered yet.' },
];
const NOW_TERMS = ['rsi', 'atr', 'momentum', 'volatility', 'levels', 'spread', 'volume', 'average'];          // "what's the RSI" asks for the number, not the meaning
/** The glossary entry a short phrase is about, when the phrase is about nothing else. */
export function glossary(phrase) {
  const t = String(phrase).toLowerCase().replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const g of GLOSSARY) {
    const m = t.match(g.names);
    if (m && !t.replace(m[0], ' ').replace(/\b(?:an?|the|tags?|labels?|lines?|levels?|index|indicators?|on|in|of|for|this|chart|here|trading|markets?|prices?|and|is|are)\b/g, ' ').trim()) return g;
  }
  return null;
}

/* ---- the structure marks: liquidity, break of structure, support, resistance, RSI ------- */
// Spelling is forgiving on purpose: "liqudity", "brake off structure" and "restance" are understood.
const MARK_KINDS = [
  ['liquidity', /\bliq\w*d\w*t\w*\b|\b(?:bsl|ssl)\b|\bstop hunts?\b|\b(?:equal|eq) (?:highs?|lows?)\b|\bsweeps?\b/],
  ['structure', /\b(?:br(?:ea|a|ia)ke?s?|broken?)\s+(?:(?:of+|in|the)\s+)?(?:market\s+)?struct\w*\b|\bbos\b|\bcho ?ch\b|\bchange of character\b|\b(?:market\s+)?structure\b/],
  ['rsi', /\brsi\b|\brelative strength(?: index)?\b|\bdivergences?\b|\boverbought\b|\boversold\b/],
  ['resistance', /\bres\w*s?t\w*nce\b/],
  ['support', /\bsup+orts?\b/],
];
const MARK_FILLER = /\b(?:can you|could you|please|draw|mark|plot|add|put|place|show|highlight|find|give|label|annotate|display|turn on|switch on|open|bring (?:back|up)|enable|load|the|a|an|all|any|some|me|my|on|in|of|for|at|to|this|that|it|its|charts?|graph|and|also|plus|with|both|then|out|up|where|is|are|latest|recent|last|nearest|key|major|main|now|here|levels?|zones?|lines?|areas?|pools?|points?|marks?|indicators?|panels?|panes?|bands?|too|as well)\b/gi;
const MARKS_NOTE = 'All of this is read from the candles and describes what the price has already done. The liquidity levels are where stops would sit: I can\u2019t see real orders. None of it is a forecast or advice.';
/** The kinds of mark a request names, in the order it names them, and the words left over once they and the filler are set aside. */
export function marks(text) {
  let rest = String(text).toLowerCase(); const found = [];
  for (const [kind, re] of MARK_KINDS) { const m = rest.match(re); if (m) found.push([m.index, kind]); }
  for (const [, re] of MARK_KINDS) rest = rest.replace(new RegExp(re.source, 'g'), ' ');
  return { kinds: found.sort((a, b) => a[0] - b[0]).map((x) => x[1]), rest: tidy(rest.replace(MARK_FILLER, ' ').replace(/[?!.,;:&+]+/g, ' ')) };
}

/** What one request means, as steps. resolve(text, strict) finds a market: strict means "only on a confident match". */
function one(raw, resolve) {
  const lc = raw.toLowerCase().replace(/[?!.]+$/, '').trim();
  if (!lc) return [];
  if (ADVICE.test(lc)) return [{ do: 'advice' }];
  if (/^(help|commands?|menu|what (?:else )?can (?:you|i) (?:do|ask|say|type)|what do you do|what are you|who are you|how do (i|you) (use|work)|capabilities|features)\b/.test(lc) || lc === '?') return [{ do: 'help' }];
  if (/^(hi|hello|hey|yo|sup|hiya|morning|afternoon|evening)\b/.test(lc) && lc.length < 16) return [{ do: 'hello' }];
  if (/^(thanks|thank you|cheers|nice|great|ok|okay|cool|perfect|ta|good)\b/.test(lc) && lc.length < 24) return [{ do: 'thanks' }];

  /** The market named in a request once its other words are set aside, or '' for the one on the chart. */
  const pickMarket = (text, stop) => { const name = tidy(text.replace(/\$?\s?\d[\d,]*(?:\.\d+)?k?\b/gi, ' ').replace(stop, ' ').replace(FILLER, ' ').replace(/[?!.,;:]+/g, ' ')); return name && resolve(name, false) ? name : ''; };

  // what a word means: "what is RSI", "explain support and resistance", "what does DELAYED mean"
  const ask = lc.match(/^(?:what(?:'s|\u2019s| is| are| does| do)?|whats|explain|define|meaning of|what do you mean by|tell me about)\s+(the\s+|an?\s+)?(.+?)(?:\s+(?:mean|means|stand for|work|works))?$/);
  if (ask) {
    const g = glossary(ask[2]), now = (ask[1] || '').trim() === 'the' && !/\b(?:mean|means|stand for|work|works)$/.test(lc);
    if (g && !(now && NOW_TERMS.includes(g.key))) return [{ do: 'explain', term: g.key }];
  }

  // price alerts: "alert me when gold goes above 3650", "my alerts", "clear alerts"
  if (/\balerts?\b/.test(lc) || (/\b(?:tell|notify|ping|warn|message|let) me\b.*\b(?:when|if|once|know)\b/.test(lc) && numbers(raw).length)) {
    const name = pickMarket(raw, /\b(?:alerts?|alarms?|tell|notify|ping|warn|message|let|me|know|when|if|once|it|price|prices|gets?|goes?|going|go|is|are|hits?|reach(?:es)?|cross(?:es)?|breaks?|rises?|falls?|drops?|dips?|climbs?|moves?|trades?|above|over|past|below|under|beneath|out|up|down|higher|lower|than|set|add|create|make|new|an?|my|all|any|every|clear|remove|delete|cancel|wipe|stop|get rid|list|show|what|which|do|i|have|got|waiting)\b/gi);
    if (/\b(clear|remove|delete|cancel|wipe|stop|get rid of)\b/.test(lc)) return [{ do: 'alerts_clear', market: name }];
    const level = numbers(raw)[0];
    if (level == null) return /\b(set|add|create|make|new)\b|\bme\b/.test(lc) ? [{ do: 'say', text: 'An alert needs a price. For example: alert me when gold goes above 3650' }] : [{ do: 'alerts_list' }];
    const direction = /\b(above|over|past|rises?|climbs?|higher|breaks? (?:out|above|up)|goes up|up to|tops?)\b/.test(lc) ? 'above' : /\b(below|under|beneath|falls?|drops?|dips?|lower|breaks? (?:down|below)|goes down|down to|loses)\b/.test(lc) ? 'below' : undefined;
    return [{ do: 'alert', market: name, price: level, direction }];
  }

  // the chart's own overlays: "hide the averages", "show the hour lines" (before the clearing rule: these are not drawings)
  const AVG = /\b(?:moving averages?|averages|ma ?(?:20|50)(?:\/50)?|mas|emas?|smas?)\b/, HOUR = /\bhour(?:ly)? (?:lines?|levels?|highs?(?: and lows?)?|h\/l|hl|range)\b/;
  if ((AVG.test(lc) || HOUR.test(lc)) && !numbers(raw.replace(/\b(?:20|50)\b/g, ' ')).length) {
    const off = /\b(?:hide|remove|turn off|switch off|get rid of|take off|lose|no|without|off)\b/.test(lc), on = /\b(?:show|turn on|switch on|add|put|bring back|display|on|with)\b/.test(lc);
    if (off || on) return [{ do: 'overlay', averages: AVG.test(lc) ? !off : undefined, hour: HOUR.test(lc) ? !off : undefined }];
  }

  // "hide rsi" takes the RSI panel away (before the clearing rule: the panel is not a drawing). Asking to remove its marks is left to that rule.
  if (/\brsi\b/.test(lc) && marks(lc).kinds.length === 1 && !/\b(?:marks?|markings?|drawings?|arrows?|divergences?|back ?test\w*)\b/.test(lc)
    && /\b(?:hide|remove|turn off|switch off|get rid of|take off|take away|lose|close|disable|no)\b.*\brsi\b|\brsi\b(?: (?:panel|pane|indicator|line|window))? off\b/.test(lc)) return [{ do: 'overlay', rsi: false }];

  // the look of the terminal
  if (/^(?:switch|change|swap|toggle|use|set|try|next)\b.*\b(?:theme|look|skin|style)\b|^(?:(?:next|other|change|switch) )?(?:theme|look)$|^(?:(?:switch|change|go) to )?(?:the )?(?:atlas|mission)(?: theme| look| mode)?$/.test(lc)) return [{ do: 'theme', name: (lc.match(/\b(atlas|mission)\b/) || [])[1] }];

  // which sessions are open
  if (/\b(?:market|trading|session) (?:hours|times)\b|\bsessions?\b|\bwhat(?:'s|\u2019s| is) open\b|\b(?:is|are|when|what|which|does|do)\b.*\b(?:london|new york|tokyo|sydney|nyse|lse|stock markets?|share markets?|markets?|exchanges?)\b.*\b(?:open|opens|closed?|closes|shut|trading)\b/.test(lc) && !numbers(raw).length) return [{ do: 'sessions' }];

  // what is moving
  if (/\b(?:movers?|gainers?|losers?|risers?|fallers?)\b|\bwhat(?:'s|\u2019s|s| is| are)? (?:moving|pumping|dumping|hot|flying|running|up (?:the )?most|down (?:the )?most)\b|\bbiggest (?:moves?|winners?|losers?|gainers?|risers?|fallers?)\b|\btop (?:coins|crypto|performers?)\b/.test(lc)) return [{ do: 'movers' }];

  // one market read on several timeframes: "check all timeframes", "the bigger picture on gold"
  if (/\b(?:all|every|each|multiple|several|different|higher|other|across(?: the)?) time ?frames\b|\bmulti[- ]?time ?frames?\b|\bmtf\b|\bbigger picture\b|\btime ?frames? (?:check|summary|overview|read)\b/.test(lc)) {
    const name = pickMarket(raw, /\b(?:all|every|each|multiple|several|different|higher|other|across|multi|time ?frames?|mtf|bigger|picture|check|read|analy[sz]e|analysis|summary|summar(?:ise|ize)|overview|trend|what(?:'s| is)?|whats|how(?:'s| is)?|does|do|look(?:s|ing)?|like|give|tell|show|open|put|see|me|is|are|it|this|that|run|quick)\b/gi);
    if (OPEN.test(raw) && !/\b(?:check|read|analy[sz]e|summar\w*|overview|trend|look(?:s|ing)? like)\b/.test(lc)) return [{ do: 'grid', markets: ['15m', '1h', '4h', '1D'].map(() => name), tfs: ['15m', '1h', '4h', '1D'] }];
    return [{ do: 'mtf', market: name }];
  }

  // two to four markets side by side in words
  if (/\bcompar(?:e|ing|ison)\b|\bdifference between\b|\bwhich (?:is|has|one is|one has)\b.*\b(?:stronger|weaker|up more|down more|moved more|moving more)\b/.test(lc)) {
    const names = raw.replace(/\b(?:compar(?:e|ing|ison)|difference|between|which|is|has|one|stronger|weaker|up|down|moved|moving|more|today|now|right|please|can you|could you|the|performance|of|how|doing|are|prices?)\b/gi, ' ').split(/\s*(?:,|\+|\band\b|\bor\b|\bvs\.?\b|\bversus\b|\bwith\b|\bto\b|\bagainst\b)\s*/i).map(tidy).filter(Boolean);
    const hits = names.filter((n) => resolve(n, false));
    return hits.length >= 2 ? [{ do: 'compare', markets: hits.slice(0, 4) }] : [{ do: 'say', text: 'Name two markets to compare. For example: compare gold and bitcoin' }];
  }

  if (/\b(undo|(remove|delete|clear|erase) (the |that |my )?last|take (that|it) (off|back))\b/.test(lc)) return [{ do: 'clear', last: true }];
  if (/\b(clear|remove|delete|wipe|erase|get rid of|take off)\b/.test(lc) && /\b(drawings?|lines?|levels?|notes?|zones?|marks?|markings?|everything|all|chart|them|it|annotations?)\b/.test(lc)) return [{ do: 'clear' }];

  const ws = lc.match(/^(?:go to |open |show |switch to |use )?(?:the )?(grid|back ?test(?:er|ing)?|trade)(?: view| workspace| mode| screen)?$/);
  if (ws) return [{ do: 'view', workspace: ws[1].startsWith('back') ? 'backtest' : ws[1] }];
  if (/^(?:(?:switch|change|go|flip) to |use |show )?(?:the )?(?:trading ?view|tv)(?: chart| view)?$/.test(lc)) return [{ do: 'view', source: 'tradingview' }];
  if (/^(?:(?:switch|change|go|flip) (?:back )?to |use |show )?(?:the )?native(?: chart| candles| view)?$/.test(lc)) return [{ do: 'view', source: 'native' }];

  // run the backtester and report: "run a backtest", "backtest rsi swing on bitcoin 1h" (a bare "backtest" just opens its workspace, above)
  if (/\bback ?test(?:ing|er|s)?\b|\btest\b.*\b(?:rules?|strategy|system)\b/.test(lc)) {
    const bt = timeframe(raw);
    const rules = /\brsi\b/.test(lc) ? 'rsi' : /\b(?:channel|donchian|turtle)\b/.test(lc) ? 'channel' : /\b(?:averages?|ma|sma|ema|cross(?:over)?)\b/.test(lc) ? 'cross' : /\bhour\b/.test(lc) ? 'hour' : undefined;
    const name = pickMarket(bt.rest, /\b(?:back ?test(?:ing|er|s)?|test|run|do|try|rules?|strategy|system|rsi|swing|channel|donchian|turtle|break ?outs?|averages?|moving|ma|sma|ema|cross(?:over)?|hour|this|that|it|these|with|using|an?|my|can you|could you|please|how|would|does|did|have|done)\b/gi);
    return [{ do: 'backtest', rules, market: name, tf: bt.tf }];
  }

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

  // structure marks: "mark liquidity", "break of structure", "mark resistance", "mark rsi", or several at once
  const all = nums.length ? null : tidy(head).match(/^(?:(?:mark|draw|show|plot) (?:everything|it all|the lot|all of it)|full mark[- ]?up|smc|smart money(?: concepts?)?)\b(.*)$/);
  if (all) {
    const name = tidy(all[1].replace(MARK_FILLER, ' '));                         // "mark everything on bitcoin 1h" opens that first
    if (!name || resolve(name, true)) return [...(name || tf ? [{ do: 'open', market: name, tf }] : []), { do: 'sr', side: 'both', brief: true }, { do: 'structure', brief: true }, { do: 'liquidity', brief: true }, { do: 'rsimarks', brief: true }, { do: 'fine', text: MARKS_NOTE }];
  }
  const mk = nums.length ? { kinds: [] } : marks(head);
  if (mk.kinds.length && (!mk.rest || resolve(mk.rest, true))) {
    const has = (k) => mk.kinds.includes(k), sr = has('resistance') || has('support');
    const groups = [has('liquidity'), has('structure'), has('rsi'), sr].filter(Boolean).length;
    const paneOn = /\b(?:show|add|put|display|turn on|switch on|open|bring (?:back|up)|enable|load|on)\b/.test(head), markish = /\b(?:mark|draw|plot|highlight|find|label|annotate|divergences?|overbought|oversold|bands?|marks?)\b/.test(head);
    const before = mk.rest || tf ? [{ do: 'open', market: mk.rest, tf }] : [];
    if (groups === 1 && has('rsi') && !markish) { if (paneOn) return [...before, { do: 'overlay', rsi: true }]; }      // "show rsi" is the panel; a bare "rsi" is still a question about the chart
    else if (groups >= 2 || has('liquidity') || has('structure') || SHOWY.test(head)) {
      const steps = []; let srDone = false;
      for (const k of mk.kinds) {
        if (k === 'resistance' || k === 'support') { if (!srDone) steps.push({ do: 'sr', side: has('resistance') && has('support') ? 'both' : k }); srDone = true; }
        else steps.push({ do: k === 'rsi' ? 'rsimarks' : k });
      }
      if (steps.length >= 2) { for (const st of steps) st.brief = true; steps.push({ do: 'fine', text: MARKS_NOTE }); }      // one closing note, not one per mark
      return [...before, ...steps];
    }
  }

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
  'Structure: \u201cmark liquidity\u201d, \u201cmark break of structure\u201d, \u201cmark resistance\u201d, \u201cmark support\u201d, \u201cmark rsi\u201d, or all at once: \u201cmark everything\u201d',
  'Write: \u201cwrite "watch this" at 3650\u201d, \u201cadd a note saying breakout\u201d',
  'Tidy: \u201cundo\u201d, \u201cclear drawings\u201d',
  'Prices: \u201cprice of silver\u201d',
  'Alerts: \u201calert me when gold goes above 3650\u201d, \u201cmy alerts\u201d, \u201cclear alerts\u201d',
  'Bigger picture: \u201ccheck all timeframes\u201d, \u201ccompare gold and bitcoin\u201d, \u201cwhat\u2019s moving\u201d, \u201cwhich markets are open\u201d',
  'Test and explain: \u201crun a backtest\u201d, \u201cbacktest rsi swing on bitcoin 1h\u201d, \u201cwhat is RSI\u201d',
  'Screen: \u201cshow rsi\u201d, \u201chide the averages\u201d, \u201cshow the hour lines\u201d, \u201cswitch theme\u201d',
];
/** Everything it can do, as examples to tap. An item marked 1 is put in the message box instead of being run, because it needs your own numbers or removes something. */
export const MENU = [
  { title: 'Read', items: [['read this chart'], ['check all timeframes'], ['what\u2019s moving'], ['compare gold and bitcoin'], ['price of silver'], ['which markets are open']] },
  { title: 'Open', items: [['open gold 15m'], ['open gold and bitcoin'], ['gold on 15m, 1h, 4h and daily'], ['daily']] },
  { title: 'Draw', items: [['mark the levels'], ['draw the trend'], ['mark the swings'], ['draw fib'], ['mark yesterday\u2019s high and low'], ['mark the highest point'], ['line at 3650 called target', 1], ['zone 3600 to 3620', 1], ['write "watch this" at 3650', 1], ['vertical line at 14:00', 1]] },
  { title: 'Structure', items: [['mark liquidity'], ['mark break of structure'], ['mark resistance'], ['mark support'], ['mark rsi'], ['mark everything']] },
  { title: 'Alerts', items: [['alert me when gold goes above 3650', 1], ['my alerts'], ['clear alerts', 1]] },
  { title: 'Test', items: [['run a backtest'], ['backtest rsi swing on bitcoin 1h']] },
  { title: 'Explain', items: [['what is RSI'], ['what is liquidity'], ['what is a break of structure'], ['what is a trend line'], ['what does DELAYED mean'], ['what is a backtest']] },
  { title: 'Screen', items: [['show rsi'], ['hide rsi'], ['hide the averages'], ['show the averages'], ['switch theme'], ['undo'], ['clear drawings', 1]] },
];
const part = (r) => (r.ok ? [r.did && { kind: 'did', text: r.did }, r.say && { kind: 'text', text: r.say }, r.lines && r.lines.length && { kind: 'list', items: r.lines }, r.note && { kind: 'fine', text: r.note }] : [{ kind: 'error', text: r.error }]).filter(Boolean);

/** A mark's reply. In a request for several marks the closing note is given once at the end, so each one leaves its own out. */
const marked = (r, s) => (s.brief ? part(r).filter((x) => x.kind !== 'fine') : part(r));

async function act(s, tools) {
  switch (s.do) {
    case 'advice': return [{ kind: 'text', text: 'I don\u2019t make buy or sell calls, and I don\u2019t predict prices: nobody can do that reliably, and I\u2019m a chart reader, not an adviser. What I can do is tell you what this chart has done so far (direction, momentum, the levels it has turned at), so the decision stays yours. Say \u201cread this chart\u201d.' }];
    case 'help': return [{ kind: 'text', text: 'Here is what I can do. Tap one to try it. The outlined ones go into the message box first, so you can change the market or the price.' }, { kind: 'menu', groups: MENU },
      { kind: 'fine', text: 'Chain requests with \u201cand\u201d: \u201copen bitcoin 15m and mark the levels\u201d. I read and draw: I can\u2019t place trades, and nothing I say is advice.' }];
    case 'hello': return [{ kind: 'text', text: 'Hello. I can read the chart, open markets, draw on it, mark liquidity, structure, support, resistance and RSI, set price alerts, check several timeframes, compare markets and run a backtest. Type help to see it all.' }];
    case 'explain': {
      const g = GLOSSARY.find((x) => x.key === s.term), out = [{ kind: 'text', text: g.text }], v = tools.look();
      if (!v.error && v.r.ok) {                                    // where the chart on screen has a number for it, say it
        const r = v.r, c = v.ctx, on = 'On this chart (' + c.ticker + ' ' + c.tf + ') ';
        const now = s.term === 'rsi' || s.term === 'momentum' ? on + 'RSI is ' + Math.round(r.momentum.rsi) + ' right now.'
          : s.term === 'atr' || s.term === 'volatility' ? on + 'a typical candle is ' + c.price(r.movement.atr) + ' (' + r.movement.atrPct.toFixed(2) + '% of the price), which is ' + r.movement.state + ' for it.'
            : s.term === 'average' && r.trend.ma20 != null ? on + 'the 20-candle average is ' + c.price(r.trend.ma20) + (r.trend.ma50 != null ? ' and the 50-candle one is ' + c.price(r.trend.ma50) : '') + '. The last price is ' + c.price(r.last) + '.' : '';
        if (now) out.push({ kind: 'fine', text: now });
      }
      return out;
    }
    case 'alert': return part(await tools.run('set_alert', { market: s.market || undefined, price: s.price, direction: s.direction }));
    case 'alerts_list': return part(await tools.run('list_alerts'));
    case 'alerts_clear': return part(await tools.run('clear_alerts', { market: s.market || undefined }));
    case 'movers': return part(await tools.run('get_movers'));
    case 'mtf': return part(await tools.run('read_timeframes', { market: s.market || undefined }));
    case 'compare': return part(await tools.run('compare_markets', { markets: s.markets }));
    case 'backtest': return part(await tools.run('run_backtest', { rules: s.rules, market: s.market || undefined, timeframe: s.tf || undefined }));
    case 'sessions': return part(await tools.run('get_sessions'));
    case 'overlay': return part(await tools.run('set_overlay', { averages: s.averages, hour_lines: s.hour, rsi: s.rsi }));
    case 'liquidity': return marked(await tools.run('mark_liquidity'), s);
    case 'structure': return marked(await tools.run('mark_structure'), s);
    case 'sr': return marked(await tools.run('mark_support_resistance', { side: s.side }), s);
    case 'rsimarks': return marked(await tools.run('mark_rsi'), s);
    case 'fine': return [{ kind: 'fine', text: s.text }];
    case 'theme': return part(await tools.run('set_theme', { name: s.name }));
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
    default: return [{ kind: 'text', text: 'I didn\u2019t catch that. I\u2019m the built-in helper, not an AI model: I follow set requests like these.' }, { kind: 'list', items: HELP.slice(0, 5) }, { kind: 'fine', text: 'Type help to see everything, with examples to tap.' }, { kind: 'text', text: 'To ask anything in your own words, the panel needs a real AI model connected.', web: 'This web edition has the built-in helper only. Asking in your own words needs an AI model, which works in the copy that runs on your own computer.' }, { kind: 'button', label: 'How to connect one', run: 'brain' }];
  }
}

/** Answer a message with the built-in assistant. Returns the parts of the reply, in order. */
export async function respond(text, tools, resolve) {
  const out = [];
  for (const step of plan(text, resolve)) out.push(...await act(step, tools));
  return out;
}

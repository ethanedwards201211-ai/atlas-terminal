/* ==========================================================================
   Settings and the market list. This is the file to edit to change what the
   terminal shows: which markets, which groups, how often things refresh.

   Every market has a feed that says where its numbers come from:
     kraken   live, straight from Kraken's public WebSocket (crypto, EUR/USD,
              GBP/USD, PAX Gold, and "xStocks": tokenised US shares)
     xaus     xaus.com's free API through the local server: gold and silver
              spot every 30 s; candles for metals, oil, S&P 500, Nasdaq, DXY
              (the source does not say how delayed those candles are)
     ref      a reference FX rate worked out from xaus.com's currency table
     tv       no numbers of our own: the chart panel shows TradingView's chart
   ========================================================================== */

export const CONFIG = {
  krakenWs: 'wss://ws.kraken.com/v2',
  spotEveryMs: 30_000,          // gold + silver spot, FX table
  delayedEveryMs: 120_000,      // each index / commodity quote
  moversEveryMs: 60_000,
  newsEveryMs: 300_000,
  bookDepth: 25,                // Kraken allows 10, 25, 100, 500, 1000
  wideSpreadPct: 0.35,          // a market whose bid and ask are further apart than this is flagged as thin
  sparkEveryMs: 900_000,        // the little 24-hour line on each Kraken row
  tvTimezone: 'Europe/London',  // the clock TradingView's chart uses
  highColor: '#00BFFF',         // hour-high line
  lowColor: '#FF1744',          // hour-low line
};

const K = (base, name, extra = {}) => ({ id: 'K:' + base + '/USD', feed: 'kraken', sym: base + '/USD', ticker: base + 'USD', name, cls: 'crypto', tv: 'KRAKEN:' + base + 'USD', aliases: [base.toLowerCase(), name.toLowerCase()], ...extra });
const S = (t, name) => ({ id: 'K:' + t + 'x/USD', feed: 'kraken', sym: t + 'x/USD', ticker: t, name, cls: 'stock', tokenized: true, tag: 'TOKEN', tv: t, aliases: [t.toLowerCase(), name.toLowerCase()] });
const X = (sym, ticker, name, cls, tv, aliases, extra = {}) => ({ id: 'X:' + sym, feed: 'xaus', sym, ticker, name, cls, tv, aliases, dp: 2, ...extra });
const R = (base, quote, name) => ({ id: 'F:' + base + quote, feed: 'ref', base, quote, ticker: base + quote, name, cls: 'fx', tag: 'REF', dp: quote === 'JPY' ? 3 : 5, tv: 'OANDA:' + base + quote, aliases: [(base + quote).toLowerCase(), (base + '/' + quote).toLowerCase()] });
const T = (ticker, name, tv, aliases) => ({ id: 'T:' + ticker, feed: 'tv', ticker, name, cls: 'chart', tag: 'CHART', tv, aliases });

/** Markets the terminal knows before any feed has answered. Kraken's full list is added to this at run time. */
export const SEED = [
  // --- metals, energy, indices: xaus.com
  X('xau', 'XAUUSD', 'Gold spot', 'metal', 'OANDA:XAUUSD', ['gold', 'xau', 'xau/usd', 'xauusd'], { spot: 'gold', spotCandles: true, tag: '30S', lot: 100, unit: 'oz', proxy: 'K:PAXG/USD' }),
  X('silver', 'XAGUSD', 'Silver spot', 'metal', 'OANDA:XAGUSD', ['silver', 'xag', 'xag/usd', 'xagusd'], { spot: 'silver', dp: 3, tag: '30S', lot: 5000, unit: 'oz' }),
  { id: 'X:gc', feed: 'xaus', sym: 'xau', ticker: 'GOLDC', name: 'Gold, chart feed', cls: 'metal', tv: 'OANDA:XAUUSD', aliases: ['goldc', 'gold candles', 'gold chart', 'gold feed'], dp: 2, proxy: 'K:PAXG/USD',
    note: 'xaus.com\u2019s candle feed for gold, with volume, on every timeframe. It does not match the spot price in the XAUUSD row (it ran about $20 higher when this was built), as a futures contract would; the source does not say which instrument it is.' },
  X('platinum', 'PLAT', 'Platinum', 'metal', 'OANDA:XPTUSD', ['platinum', 'xpt', 'xptusd']),
  X('palladium', 'PALL', 'Palladium', 'metal', 'OANDA:XPDUSD', ['palladium', 'xpd', 'xpdusd']),
  X('oil', 'WTI', 'Crude oil (WTI)', 'energy', 'OANDA:WTICOUSD', ['oil', 'wti', 'crude', 'usoil', 'cl']),
  X('sp500', 'SPX', 'S&P 500', 'index', 'OANDA:SPX500USD', ['spx', 'sp500', 's&p', 's&p 500', 'us500'], { proxy: 'K:SPYx/USD' }),
  X('nasdaq', 'NDQ', 'Nasdaq', 'index', 'OANDA:NAS100USD', ['nasdaq', 'ndx', 'ndq', 'nas100', 'us100'], { proxy: 'K:QQQx/USD' }),
  X('dxy', 'DXY', 'US Dollar Index', 'index', 'CAPITALCOM:DXY', ['dxy', 'dollar', 'dollar index', 'usd']),

  // --- FX: two liquid pairs live from Kraken, the rest as reference rates
  { id: 'K:EUR/USD', feed: 'kraken', sym: 'EUR/USD', ticker: 'EURUSD', name: 'Euro / US dollar', cls: 'fx', tv: 'OANDA:EURUSD', aliases: ['eurusd', 'eur/usd', 'euro', 'eur'], lot: 100000, unit: 'EUR' },
  { id: 'K:GBP/USD', feed: 'kraken', sym: 'GBP/USD', ticker: 'GBPUSD', name: 'Pound / US dollar', cls: 'fx', tv: 'OANDA:GBPUSD', aliases: ['gbpusd', 'gbp/usd', 'cable', 'pound', 'sterling', 'gbp'], lot: 100000, unit: 'GBP' },
  R('USD', 'JPY', 'US dollar / Yen'), R('USD', 'CHF', 'US dollar / Swiss franc'), R('USD', 'CAD', 'US dollar / Canadian dollar'),
  R('AUD', 'USD', 'Australian dollar / US dollar'), R('EUR', 'GBP', 'Euro / Pound'), R('GBP', 'JPY', 'Pound / Yen'),

  // --- crypto: Kraken
  K('BTC', 'Bitcoin', { tv: 'COINBASE:BTCUSD', aliases: ['btc', 'bitcoin', 'xbt', 'btc/usd'] }),
  K('ETH', 'Ethereum', { tv: 'COINBASE:ETHUSD', aliases: ['eth', 'ethereum', 'ether', 'eth/usd'] }),
  K('SOL', 'Solana'), K('XRP', 'XRP', { aliases: ['xrp', 'ripple'] }), K('DOGE', 'Dogecoin', { aliases: ['doge', 'dogecoin'] }),
  K('ADA', 'Cardano'), K('LINK', 'Chainlink'), K('AVAX', 'Avalanche'), K('LTC', 'Litecoin'), K('DOT', 'Polkadot'),
  K('SUI', 'Sui'), K('BCH', 'Bitcoin Cash'), K('XLM', 'Stellar'), K('TRX', 'Tron'), K('UNI', 'Uniswap'), K('AAVE', 'Aave'), K('NEAR', 'Near'),
  K('PAXG', 'PAX Gold (gold token)', { cls: 'metal', tag: 'TOKEN', tv: 'KRAKEN:PAXGUSD', aliases: ['paxg', 'pax gold', 'gold token'] }),

  // --- US shares as xStocks: tokens on Kraken that track the real share. Not the exchange's own price.
  S('AAPL', 'Apple'), S('NVDA', 'Nvidia'), S('TSLA', 'Tesla'), S('MSFT', 'Microsoft'), S('AMZN', 'Amazon'), S('GOOGL', 'Alphabet'),
  S('META', 'Meta'), S('AMD', 'AMD'), S('NFLX', 'Netflix'), S('COIN', 'Coinbase'), S('MSTR', 'Strategy'), S('PLTR', 'Palantir'),
  S('SPY', 'S&P 500 ETF'), S('QQQ', 'Nasdaq 100 ETF'), S('GLD', 'Gold ETF'),

  // --- chart only: no free number feed, so these open TradingView's chart
  T('XAUPEP', 'Gold, Pepperstone', 'PEPPERSTONE:XAUUSD', ['pepperstone', 'pepperstone gold', 'gold pepperstone', 'gold on pepperstone', 'xauusd pepperstone', 'pepperstone xauusd', 'xaupep']),
  T('UK100', 'FTSE 100', 'OANDA:UK100GBP', ['ftse', 'ftse 100', 'uk100', 'footsie']),
  T('DE40', 'DAX', 'OANDA:DE30EUR', ['dax', 'de40', 'ger40']),
  T('US30', 'Dow Jones', 'OANDA:US30USD', ['dow', 'dow jones', 'us30', 'djia']),
  T('JP225', 'Nikkei 225', 'OANDA:JP225USD', ['nikkei', 'jp225', 'japan']),
  T('BRENT', 'Brent crude', 'OANDA:BCOUSD', ['brent', 'ukoil']),
  T('NATGAS', 'Natural gas', 'OANDA:NATGASUSD', ['natgas', 'gas', 'natural gas']),
  T('COPPER', 'Copper', 'OANDA:XCUUSD', ['copper', 'xcu']),
  T('US10Y', 'US 10-year yield', 'TVC:US10Y', ['us10y', '10y', 'yield', 'treasury']),
  T('VIX', 'Volatility index', 'CAPITALCOM:VIX', ['vix', 'volatility']),
];

/** What to say above an order book that belongs to a stand-in market (see `proxy` above). */
export const PROXY_NOTE = {
  'K:PAXG/USD': 'Live stand-in: PAX Gold, a gold token traded on Kraken. It follows gold but is not the spot price, so its levels differ.',
  'K:SPYx/USD': 'Live stand-in: the tokenised S&P 500 ETF (SPY) on Kraken. It follows the index at about a tenth of its level.',
  'K:QQQx/USD': 'Live stand-in: the tokenised Nasdaq 100 ETF (QQQ) on Kraken. It follows the index, at a different price level.',
};

/** The Markets panel, top to bottom. */
export const BOARD = [
  { title: 'Metals & energy', ids: ['X:xau', 'X:silver', 'X:gc', 'T:XAUPEP', 'X:platinum', 'X:palladium', 'X:oil', 'K:PAXG/USD'] },
  { title: 'Indices', ids: ['X:sp500', 'X:nasdaq', 'X:dxy'] },
  { title: 'FX', ids: ['K:EUR/USD', 'K:GBP/USD', 'F:USDJPY', 'F:USDCHF', 'F:USDCAD', 'F:AUDUSD', 'F:EURGBP', 'F:GBPJPY'] },
  { title: 'Crypto', ids: ['K:BTC/USD', 'K:ETH/USD', 'K:SOL/USD', 'K:XRP/USD', 'K:DOGE/USD', 'K:ADA/USD', 'K:LINK/USD', 'K:AVAX/USD', 'K:LTC/USD', 'K:SUI/USD'] },
  { title: 'US shares (tokenised)', ids: ['K:AAPLx/USD', 'K:NVDAx/USD', 'K:TSLAx/USD', 'K:MSFTx/USD', 'K:AMZNx/USD', 'K:GOOGLx/USD', 'K:METAx/USD', 'K:AMDx/USD', 'K:SPYx/USD', 'K:QQQx/USD'] },
  { title: 'Chart only', ids: ['T:UK100', 'T:DE40', 'T:US30', 'T:JP225', 'T:BRENT', 'T:NATGAS', 'T:COPPER', 'T:US10Y', 'T:VIX'] },
];

export const DEFAULTS = {
  focus: 'X:xau',
  grid: 'gold-pepperstone',     // which of GRID_PRESETS the Grid workspace opens with the first time
  tape: ['X:xau', 'X:silver', 'X:oil', 'X:sp500', 'X:nasdaq', 'X:dxy', 'K:EUR/USD', 'K:GBP/USD', 'K:BTC/USD', 'K:ETH/USD', 'K:SOL/USD', 'K:AAPLx/USD', 'K:NVDAx/USD', 'K:TSLAx/USD'],
};

/** Where each number comes from, in words, for the tag on every row. */
export const TAGS = {
  LIVE: 'Live from Kraken, tick by tick. Change is over the last 24 hours.',
  '30S': 'Spot price from xaus.com, refreshed every 30 seconds. An indicative mid-market rate, not a price you can deal on.',
  DELAYED: 'From xaus.com\u2019s candle feed, checked every couple of minutes. The source does not say how far behind the market it runs, so treat it as delayed. Change is measured from the last candle of the previous session.',
  TOKEN: 'A token traded on Kraken that tracks the real asset. Live, but it can differ from the exchange price, most of all when that market is closed.',
  REF: 'Reference rate worked out from xaus.com\u2019s currency table. Indicative, with no change figure.',
  CHART: 'No free number feed for this one. Selecting it opens TradingView\u2019s chart.',
  WIDE: 'Thin market: the best buy and sell prices are far apart, so the last price may be old.',
  OLD: 'The source has not sent a fresh price. This is the last one it gave.',
  OFF: 'This feed is not answering, so there is no price to show. The terminal keeps trying.',
  WAIT: 'Waiting for the first price from this feed.',
};

/** Chart timeframes. kraken = minutes; xaus = [interval, range] as that API names them. */
export const TIMEFRAMES = [
  { id: '1m', label: '1m', kraken: 1, xaus: ['1m', '1d'], sec: 60 },
  { id: '5m', label: '5m', kraken: 5, xaus: ['5m', '5d'], sec: 300 },
  { id: '15m', label: '15m', kraken: 15, xaus: ['15m', '5d'], sec: 900 },
  { id: '1h', label: '1h', kraken: 60, xaus: ['1h', '3mo'], sec: 3600 },
  { id: '4h', label: '4h', kraken: 240, xaus: ['1h', '3mo'], sec: 14400, xausGroup: 4 },   // xaus has no 4h: built from 1h bars
  { id: '1D', label: '1D', kraken: 1440, xaus: ['1d', '2y'], sec: 86400 },
  { id: '1W', label: '1W', kraken: 10080, xaus: ['1wk', '5y'], sec: 604800 },
];

/** Sessions in each centre's own local time, so daylight saving looks after itself. Hours are decimals: 9.5 is 09:30. Holidays are not modelled. */
export const SESSIONS = [
  { name: 'Sydney', kind: 'fx', tz: 'Australia/Sydney', open: 7, close: 16 },
  { name: 'Tokyo', kind: 'fx', tz: 'Asia/Tokyo', open: 9, close: 18 },
  { name: 'London', kind: 'fx', tz: 'Europe/London', open: 8, close: 17 },
  { name: 'New York', kind: 'fx', tz: 'America/New_York', open: 8, close: 17 },
  { name: 'LSE shares', kind: 'shares', tz: 'Europe/London', open: 8, close: 16.5 },
  { name: 'NYSE shares', kind: 'shares', tz: 'America/New_York', open: 9.5, close: 16 },
];

export const FX_MATRIX = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD'];

/**
 * Ready-made arrangements for the Grid workspace. Each tile is a market and a timeframe.
 * The Grid's Preset menu lists these; add your own here. Two, four or six tiles.
 */
export const GRID_PRESETS = [
  { id: 'gold-pepperstone', name: 'Gold on Pepperstone: 15m, 1h, 4h, 1D', tiles: [{ id: 'T:XAUPEP', tf: '15m' }, { id: 'T:XAUPEP', tf: '1h' }, { id: 'T:XAUPEP', tf: '4h' }, { id: 'T:XAUPEP', tf: '1D' }] },
  { id: 'gold-own', name: 'Gold, terminal candles: 15m, 1h, 4h, 1D', tiles: [{ id: 'X:gc', tf: '15m' }, { id: 'X:gc', tf: '1h' }, { id: 'X:gc', tf: '4h' }, { id: 'X:gc', tf: '1D' }] },
  { id: 'majors', name: 'Gold, Bitcoin, Pound, S&P 500', tiles: [{ id: 'X:xau', tf: '15m' }, { id: 'K:BTC/USD', tf: '15m' }, { id: 'K:GBP/USD', tf: '15m' }, { id: 'X:sp500', tf: '15m' }] },
  { id: 'crypto', name: 'Crypto: BTC, ETH, SOL, XRP', tiles: [{ id: 'K:BTC/USD', tf: '15m' }, { id: 'K:ETH/USD', tf: '15m' }, { id: 'K:SOL/USD', tf: '15m' }, { id: 'K:XRP/USD', tf: '15m' }] },
  { id: 'bitcoin-mtf', name: 'Bitcoin: 5m, 15m, 1h, 4h, 1D, 1W', tiles: [{ id: 'K:BTC/USD', tf: '5m' }, { id: 'K:BTC/USD', tf: '15m' }, { id: 'K:BTC/USD', tf: '1h' }, { id: 'K:BTC/USD', tf: '4h' }, { id: 'K:BTC/USD', tf: '1D' }, { id: 'K:BTC/USD', tf: '1W' }] },
];

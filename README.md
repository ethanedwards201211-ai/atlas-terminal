# ATLAS//TERMINAL, web edition

A market dashboard that runs entirely in the browser: crypto, gold, silver,
currencies and a few indices, with charts on several timeframes, a grid of
tiles, drawing tools, a backtester and a built-in chart helper.

Live page: https://ethanedwards201211-ai.github.io/atlas-terminal/

It is for watching markets. It cannot place trades, it does not predict
prices, and nothing on it is advice. Free prices can be late or wrong.

## Where the numbers come from

Each viewer's own browser asks the sources directly; this page stores and
re-serves nothing.

- [Kraken](https://www.kraken.com/) public market data (crypto, EUR/USD,
  GBP/USD, tokenised shares). Kraken asks for its permission before any
  non-personal commercial use of this data: marketdata@kraken.com.
- [xaus.com](https://xaus.com/) free API (gold and silver spot, currency
  table, delayed candles for metals, oil and indices). Indicative mid-market
  prices, not quotes to deal on.
- Charts marked TradingView, and the headlines, are
  [TradingView](https://www.tradingview.com/) widgets using its own data.

## What is in here

Plain text files, no build step: `index.html`, `css/`, `js/`. The chart
library is [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)
(Apache 2.0), loaded from jsDelivr and pinned by checksum. The fonts (Barlow,
Chakra Petch, JetBrains Mono, Roboto Mono) load from jsDelivr as well, from
the Fontsource packages at a fixed version. Their licences are in `licences/`.

This folder is generated from the desktop edition by `tools/make_web.py`;
change things there and rebuild instead of editing these files.

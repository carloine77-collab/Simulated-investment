# Public market quote collection

The site is still a static GitHub Pages app. A scheduled GitHub Actions job collects a curated watchlist and updates \`src/data/market-snapshot.json\`; no browser-side secret, broker account, or paid API key is required.

## Scope

The watchlist focuses on liquid, widely followed A-share, Hong Kong, and US securities. It is deliberately not the entire 15,000+ security master. Search can still find the full security master, but a security without a valid quote remains unavailable for price-based simulation.

The collector queries Eastmoney's public quote endpoint for each selected security with bounded concurrency, then maps returned rows to existing security-master IDs. It requires the source quote timestamp (\`f86\`); it will not invent a market date or timestamp when the source omits it. If too few valid rows are returned, the run fails without replacing the snapshot.

## Refresh schedule

GitHub Actions runs every 30 minutes and can also be started manually from the repository's Actions tab. A successful snapshot commit triggers the Pages deployment workflow.

Scheduled Actions are not a guaranteed real-time streaming service. Runs may be delayed or skipped by GitHub, and the upstream source can throttle, change fields, or become unavailable.

## Data quality and execution limits

- Source quotes are labelled as public scraped quotes with real-time/delay status unverified. Do not present them as exchange-authorized real-time prices.
- Each quote carries its source market timestamp and the actual collection timestamp.
- Previous close is marked source-verified only when the source provides a positive previous-close field.
- The collector does not create bid/ask depth, trade prints, partial-fill queues, HKEX VCM states, or US LULD bands.
- Existing trading-engine controls remain in force. Missing IPO verification, board-lot data, market-control state, or order-book data must not be guessed.
- Failed runs preserve the last successfully collected snapshot. The app's quote freshness checks still determine whether an old quote can be used.

## Upstream endpoint

- \`https://push2.eastmoney.com/api/qt/stock/get\`

This is an undocumented public website endpoint, not a licensed or guaranteed API. It may be rate-limited or changed without notice. Use is limited to this personal simulation project; no redistribution or commercial use is implied.

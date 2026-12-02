# Public market quote collection

The project uses two separate public-web quote paths.

## On-demand quote for the full security directory

The security master contains the searchable exchange listings already shipped with the app. When a user selects any security in that directory, the browser requests that single security's quote from Eastmoney's public quote page endpoint using JSONP, avoiding a browser CORS dependency. The selected security is refreshed every 15 seconds while the app is open. A manual refresh is also available.

The app validates the returned symbol, positive price, previous-close/change consistency, source timestamp, and market timezone. It marks the quote as usable for simulated execution only while both the collection time and source quote timestamp are within 90 seconds. If the source is delayed, stale, mismatched, missing a timestamp, or unavailable, the app blocks simulated execution rather than silently falling back to an old price.

This is still an undocumented public website endpoint. The real-time/delay entitlement is not verified, and the source may throttle requests or change behavior. JSONP is a browser compatibility mechanism, not a service guarantee.

## Background snapshot for commonly followed securities

A GitHub Actions job refreshes a curated watchlist and updates \`src/data/market-snapshot.json\` every 30 minutes. It provides a broad fallback view for commonly followed securities. It is not a real-time feed and does not make a security eligible for simulated execution.

## Coverage and execution

The app's local security master is broader than the curated snapshot watchlist. A security can therefore be searched and selected even if it has no embedded snapshot quote; the on-demand request attempts to retrieve its quote when selected.

The public quote path supplies a latest-price snapshot only. It does not fabricate bid/ask depth, trade prints, partial-fill queues, HKEX VCM states, or US LULD bands. Without a separately verified order book, simulated execution uses the latest public quote as a reference price and does not claim exchange-grade slippage or queue matching.

## Upstream endpoint

- \`https://push2.eastmoney.com/api/qt/stock/get\`

The endpoint is not a licensed or guaranteed market-data API. It may be rate-limited, delayed, or changed without notice. No redistribution or commercial use is implied.

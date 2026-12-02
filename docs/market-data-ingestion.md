# Public market data, execution, and account accounting

The app is a browser-based simulation. It does not send real orders to an exchange or broker and does not use a broker account.

## Quote refresh

The local security master is searchable independently of quote availability. When a user selects a security, the browser requests its quote from Eastmoney's public quote endpoint using JSONP. The selected security is refreshed every 15 seconds while the app is open.

The portfolio scheduler separately rotates through pending-order securities, holdings, and watchlist entries. It refreshes at most three securities per pass, sequentially, and reads the latest portfolio state through a ref so quote updates do not leave it with stale account data. Pending-order securities receive a separate trade-print refresh; recently retrieved prints are not requested again immediately.

The app validates the returned symbol, positive price, previous-close/change consistency, source timestamp, and market timezone. A quote is eligible for simulated execution only while both collection time and source quote timestamp are within 90 seconds. A book snapshot must be no older than 30 seconds. Stale, mismatched, missing, or unavailable data blocks execution rather than falling back silently to a local snapshot.

## Public depth and trade prints

The quote request asks for Eastmoney's bid/ask level fields. A-share displayed quantities are normalized from lots to shares; Hong Kong and US quantities are retained in shares. The app checks both sides, price ordering, crossed/locked books, security identity, market date, source URL, and freshness. It records whether all five levels are present on both sides; partial depth is not mislabeled as a complete five-level book.

For a marketable order, the simulator walks the visible opposing levels and records level-by-level fills, VWAP, and estimated slippage. An order that exceeds displayed depth can partially fill. A remaining limit order can stay in the queue model. The app requests public trade prints for securities with pending orders and uses only prints with a parsed price, quantity, timestamp, and aggressor side to advance an estimated queue.

This is still an undocumented public website feed, not an exchange-direct or licensed order book. Aggregated depth does not reveal the user's true queue position, hidden liquidity, venue routing, or all off-exchange executions. The queue model is an estimate, not a guarantee of exchange execution. If no valid depth is available, market orders and immediately marketable limit orders are blocked; a non-marketable limit order may rest until valid depth becomes available. Limit orders default to DAY and expire when the market date advances; GTC is supported by the engine but is not currently exposed as a ticket option.

## Intraday and historical charts

For the selected security, the app requests public daily OHLCV bars and intraday trend points. Intraday data is refreshed once per minute during the market session. The daily series uses forward-adjusted bars. Bundled snapshot curves without a verified history source are not presented as live historical data.

These endpoints can be delayed, rate-limited, incomplete, or changed without notice. A failed history request does not affect the quote or account ledger.

## FX controls

Reference FX rates are stored with their observation dates. New HKD/USD trades and currency exchanges require a reference rate no older than seven calendar days. If an account contains foreign cash or holdings whose current FX rate is missing or stale, the app marks the CNY valuation as unreliable and suppresses the calculated return instead of presenting a precise-looking figure. External cash flows retain the FX rate used when they were recorded.

## Trading calendars

The app includes exchange holiday schedules for A-shares and Hong Kong through 2027 and US equities through 2028, including known half-days. A market/year outside the loaded calendar is closed by default. The calendar does not automatically know about unscheduled exchange halts, security-specific suspensions, corporate-action trading adjustments, or every instrument-specific session.

## Account ledger

Open buy orders determine reserved cash; account updates reconcile the reserve totals from the remaining open orders. The ledger audit checks cash, reservations, position-lot quantities, duplicate order identifiers, sell-order reservations, pending settlements, external cash flows, and corporate-action entries.

Limit orders support partial fills, remaining quantities, cancellation, and DAY expiry. Brokerage minimums are carried across partial fills at the order level rather than charged repeatedly for each fill.

External deposits and withdrawals are recorded separately from trading cash flows. The performance view calculates a money-weighted annualized return from initial capital, dated external flows, and current account value.

## Corporate actions

Split, stock-dividend, and cash-dividend entries can be registered against a holding after the user checks the issuer/exchange announcement and confirms that check. The app stores the HTTPS source link and prevents duplicate action IDs. Future cash dividends are recorded as pending settlements. This is a manual, source-confirmed workflow; corporate actions are not yet automatically discovered or reconciled from an upstream feed. Withholding tax and fractional-share cash-in-lieu are not automatically calculated; actions that create fractional lots are rejected.

## Upstream endpoints

- `https://push2.eastmoney.com/api/qt/stock/get`
- `https://push2.eastmoney.com/api/qt/stock/details/get`
- `https://push2his.eastmoney.com/api/qt/stock/kline/get`
- `https://push2his.eastmoney.com/api/qt/stock/trends2/get`

These are public website endpoints, not guaranteed or licensed market-data APIs. They may be rate-limited, delayed, or changed without notice. No redistribution or commercial-use rights are implied.

# Market data ingestion and simulated execution

This project uses manually curated local snapshots. It does not invent live prices, order books, VCM states, or LULD bands.

## Quote record

Each entry in `src/data/market-snapshot.json` must include:

- `id`: exact security-master ID, including exchange prefix
- `symbol`, `market`, `currency`
- `price`, `changePercent`
- `marketDate`: exchange-local trading date, `YYYY-MM-DD`
- `marketTime`: exchange-local quote time and timezone
- `retrievedAt`: ISO-8601 timestamp when this data was collected
- `source` and an HTTPS `sourceUrl`

A quote is not treated as current merely because it exists in the JSON file. Its market date and collection timestamp are checked separately.

## Market-specific execution controls

### A shares

For an ordinary A-share equity, execution requires:

- a source-verified previous close (`prevClose`, `prevCloseVerified: true`)
- a per-security verified first-listing date (`ipoListingDate`, `ipoRuleVerified: true`)
- a valid trading-day calendar and the applicable board/ST price-limit rule

If the listing date is unknown, the app blocks the trade rather than guessing whether the security is in its IPO first-five-trading-day exemption period.

### Hong Kong shares

Execution requires a verified board lot and a fresh VCM state:

```json
{
  "ruleVerified": true,
  "applicable": true,
  "monitoring": true,
  "referencePrice5mAgo": 100.0,
  "thresholdPct": 10,
  "coolingOffUntil": null,
  "retrievedAt": "2026-12-01T02:00:00.000Z"
}
```

When VCM is not applicable, `applicable: false` must still be explicitly verified. A missing state is not treated as “not applicable”. Monitoring data older than 30 seconds is rejected.

### US shares

Execution requires a fresh, verified LULD state:

```json
{
  "ruleVerified": true,
  "status": "banded",
  "lowerBand": 95.0,
  "upperBand": 105.0,
  "retrievedAt": "2026-12-01T15:00:00.000Z"
}
```

Allowed statuses are `normal`, `banded`, and `paused`. A banded state must include valid lower and upper bands. Monitoring data older than 30 seconds is rejected.

## Five-level order book and trade prints

An order-book record must be tied to the exact quote and security:

```json
{
  "verified": true,
  "securityId": "NASDAQ:AAPL",
  "market": "美股",
  "marketDate": "2026-12-01",
  "source": "licensed exchange/broker feed",
  "sourceUrl": "https://example.com/market-data-documentation",
  "retrievedAt": "2026-12-01T15:00:00.000Z",
  "bids": [
    { "price": 99.99, "quantity": 100 },
    { "price": 99.98, "quantity": 200 }
  ],
  "asks": [
    { "price": 100.01, "quantity": 80 },
    { "price": 100.02, "quantity": 120 }
  ],
  "trades": [
    {
      "id": "exchange-print-id",
      "time": "2026-12-01T14:59:59.500Z",
      "price": 100.01,
      "quantity": 20,
      "aggressorSide": "买方主动"
    }
  ]
}
```

The example is a schema illustration, not a real quote. Quantities are shares, not lots. Level prices and sizes must come from the same source snapshot. Trade IDs must be unique; prints must include timestamp, price, quantity, and aggressor side.

A book is accepted only when its security ID, market, market date, source URL, and timestamp match the quote; it must be no more than 30 seconds old at execution time.

## Execution behavior

- Market orders consume visible asks (buy) or bids (sell), level by level.
- The recorded execution price is the filled VWAP. Slippage is measured against the book midpoint.
- A market order's unfilled remainder is cancelled (IOC-style).
- A limit order first consumes marketable visible depth. Any remainder stays pending and reserves only the remaining buy cash or sell quantity.
- Queue position is an estimate: the engine starts with displayed same-price size ahead and advances only on later public prints at that price with the opposite aggressor. It does not model order-level FIFO, cancellations, hidden liquidity, broker queues, or other venues.
- Without a valid book, execution is explicitly marked as reference-price simulation. It has no depth-based slippage, partial fills, or queue model and is allowed only on the quote's own trading date.

## Data limitations

A public delayed/closing quote is not a substitute for an exchange depth feed. HKEX L2, Nasdaq TotalView, and NYSE proprietary depth feeds are licensed market-data products. Do not fill missing fields with synthetic prices or generated order-book levels. If a valid feed is unavailable, leave the fields absent and let the app block the corresponding execution path.

# Market-data provider evaluation

Last checked: 2026-12-03

## Collection result

The first probe pass failed across all seven exchange groups, with HTTP 502 responses from the primary/delay hosts and remote disconnects from the 82/91 hosts. A subsequent bounded run (5-second request timeout, four workers, one selected endpoint per group) found the primary `push2.eastmoney.com` endpoint available for five groups:

| Exchange | Watchlist success | Source timestamp (UTC) | Result |
|---|---:|---|---|
| SSE | 19/19 (100%) | 2026-12-02 08:11:55 | available |
| SZSE | 28/28 (100%) | 2026-12-02 07:34:57 | available |
| HKEX | 13/33 (39.39%) | 2026-12-02 08:08:07 | available; 20 HTTP 502 failures |
| NASDAQ | 1/50 (2.00%) | 2026-12-02 08:38:23 | available; 49 failures |
| NYSE | 1/42 (2.38%) | 2026-12-02 08:38:25 | available; 41 failures |
| BSE | disabled | — | independent provider required |
| AMEX | disabled | — | independent provider required |

The 62 accepted rows were retrieved at 2026-12-02 18:38:15 UTC, but the snapshot commit failed because the job tried to rebase a stale copy over a concurrent update to `market-snapshot.json`. They are not in the committed snapshot. The committed snapshot still has 298 older quote rows. The source timestamps above are many hours older than retrieval, so they are not fresh prices; the new 60-minute source-time gate marks them stale.

This is a GitHub-hosted runner result, not proof that every endpoint is unreachable from every user's browser or network. BSE and AMEX are now disabled in both the Eastmoney browser resolver and collector. Do not add more Eastmoney hosts for these groups.

## Candidate providers

| Provider | Coverage and latency | Cost / entitlement | What it does not establish |
|---|---|---|---|
| Futu OpenAPI / OpenD | HK stocks; US listed stocks including NYSE American, NYSE and Nasdaq. API supports snapshots, streaming quotes, trades and order books. | Requires Futu/Moomoo login, OpenD, compliance confirmation and market-data entitlements. Global users currently receive HK LV1 free; HK LV2 (10 levels) is paid. US LV3 is advertised as a free promotion (Nasdaq Basic + TotalView + NYSE ArcaBook); entitlements and promotion can change. | Futu's permissions table says international OpenD IPs do not receive A-share data; BSE is therefore not covered for this account class. AMEX listing coverage does not by itself prove AMEX order-book depth; validate actual per-symbol venue/depth. |
| TrueData | BSE market data is available in its product suite. Its Workspace advertises a 15-minute delayed view; this is a product UI, not an API feed. | Workspace plans explicitly exclude API access; API access requires separate application and approval. The published API terms prohibit virtual/paper/mock trading and say real-time feeds cannot be used in educational apps; only at least one-day delayed data may be used there after exchange approval. | **Not eligible for this simulated-trading app under the published terms** unless TrueData and BSE grant a written exception. Its BSE Market Depth API advertises top-five bid/ask levels, but that does not override the use restrictions. |
| BSE direct market data | Official BSE market-data products include delayed and real-time products. | Registration/KYC and a selected paid data product; confirm display/API rights and pricing with BSE. | No public unauthenticated real-time API. |
| Alpaca | Free Basic provides real-time IEX only, up to 30 WebSocket symbols; paid Algo Trader Plus is listed at USD 99/month and provides all-US-exchange SIP coverage (CTA + UTP). | API key/secret required. SIP plan is paid. | IEX-only data is not consolidated US market coverage. SIP quote/trade access does not, by itself, prove that the API exposes official LULD band messages or full depth. |
| Twelve Data | Paid plans provide real-time quotes across listed US equities, including NYSE American, but the default feed represents about 5% of total US trading volume; consolidated full-market coverage requires a separate licensed arrangement. | Real-time is in paid plans. Standard plans cover personal/commercial use; external distribution requires a redistribution add-on. | No full-market consolidated depth and not a substitute for CTA/UTP LULD bands. |

## Exchange-control and depth constraints

- HKEX's 15-minute delayed vendor product is Level 1 plus the last four trades; it excludes order depth and broker IDs. Delayed data must be visibly timestamped and sourced from a vendor directly connected to HKEX. It cannot supply VCM live state or a five-level book.
- HK VCM requires official real-time HKEX OMD-C data. Keep eligible securities blocked when the current, security-matched VCM state is absent or stale.
- US LULD bands are disseminated through CTA/UTP SIP infrastructure. Do not derive bands from last price or use a non-consolidated quote as a substitute. Keep US orders blocked until a verified current SIP LULD state is available.
- A-share five-level L1 and BSE depth still require an authorized source with a documented quantity unit. Do not infer lot/share multipliers from display conventions.
- A valid-looking book is not accepted as a verified five-level book until both sides contain five contiguous levels, timestamps are valid, quantities are normalized and the book passes ordering, gap, crossed-market and abnormal-size checks.

## Integration decision

1. Keep Eastmoney disabled for BSE and AMEX. Do not add more hosts.
2. Futu OpenD is the strongest single-account candidate for HK and US quote/order-book experiments, subject to actual account entitlements and venue-level sample validation. It requires a locally running OpenD bridge; it is not a static GitHub Pages REST source.
3. Do not use TrueData for this simulator under its published virtual-trading restrictions. For BSE, request a BSE-authorized vendor/API that explicitly permits simulated trading and the required display delay; the free Workspace is not API access.
4. Alpaca SIP is a possible paid consolidated US quote source, but LULD message availability and order-book depth must be confirmed separately before integration.
5. Keep the existing strict VCM/LULD adapters fail-closed. No source adapter may set `ruleVerified=true` without explicit entitlement confirmation and a fresh source timestamp.
6. Do not enable a provider until a real sample from each supported exchange passes symbol identity, timestamp, quantity-unit and depth validation.

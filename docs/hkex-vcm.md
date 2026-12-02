# HKEX VCM eligibility data

The repository refreshes \`src/data/vcm-security-list.json\` from the official HKEX
Volatility Control Mechanism securities page and its linked CSV file.

- Source page: https://www.hkex.com.hk/Services/Trading/Securities/Securities-Lists/Volatility-Control-Mechanism-%28VCM%29-Securities?sc_lang=en
- Refresh: GitHub Actions, weekdays at 01:20 UTC; manual dispatch is also enabled.
- Selection rule: use the latest list whose effective date is not later than the current Hong Kong calendar date. This avoids activating a future-dated list early.
- Validation: reject a missing CSV, an unparseable code/threshold, or a list containing fewer than 50 securities. The output is replaced atomically only after validation.
- Current verified snapshot: effective 2026-12-01; 609 securities.

The static list answers only whether a security is within VCM scope and which threshold applies.
It does **not** provide a live VCM monitoring state, a reference price from five minutes ago,
or an active cooling-off period. Those still require a fresh per-security feed. A verified
non-VCM security does not need a VCM live-state record; a VCM-covered security remains blocked
unless its live monitoring state is verified. If the static list is missing or stale, eligibility
is unknown and the application fails closed.

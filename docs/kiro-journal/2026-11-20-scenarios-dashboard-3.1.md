## 2026-11-20: scenarios-dashboard task 3.1 Pure modules: config, headers, hosts, rate limiter, body cap, router; invariant 8
- Kiro features: specs (design.md gave the config table, bucket parameters, and Properties 2 and 3), steering (security-invariants rule 8 rewritten), property-based testing (admission bound and Host matching).
- PBT catches: none. Property 2 and Property 3 passed on the first run.
- Notes: the rate limiter uses integer token units so the admission bound is exact; the least-recently-used bucket is dropped when the 10 000 cap is hit.

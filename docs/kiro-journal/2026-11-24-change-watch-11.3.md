## 2026-11-24: change-watch task 11.3 Write unit tests for config loading and store trimming
- Kiro features: specs (requirements 3.1, 3.2, 3.6 and the task list showed which cases already had tests); property-based testing (existing Property 5 already covers the cap, so none was added).
- PBT catches: none.
- Notes: added only missing cases: 5 more rejected TRACKER_SERVERS shapes, two interval boundaries, and per-server and default (200) row cap tests.

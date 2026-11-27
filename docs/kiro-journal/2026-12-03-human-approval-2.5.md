## 2026-12-03: human-approval task 2.5 Property 6: settings round trip
- Kiro features: spec design.md (Property 6 wording and limits), testing steering (title and Feature comment rules), property-based testing with fast-check.
- PBT catches: writeApprovalSettings rename onto an existing config throws EPERM on Windows; counterexample `[{rules:[],holdMs:1000,graceMs:5004,maxPending:68},{k:[null]},false]`, data-independent and intermittent (failed at run 3 and run 20).
- Notes: fixed by making writeApprovalSettings use the shared writeTextAtomic (ports.ts), which retries EPERM/EBUSY/EACCES with backoff and removes the temp file on final failure. Passes at FC_NUM_RUNS=500; the defect test got a 60 s timeout so it can run at 500.

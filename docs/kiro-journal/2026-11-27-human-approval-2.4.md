## 2026-11-27: human-approval task 2.4 File approval store
- Kiro features: spec (design.md file-store layout and write-once decision), shared `runApprovalStoreContract` suite reused unchanged for the file store, existing keystore ACL approach reused for the directory.
- PBT catches: none (no property test in this task).
- Notes: exclusive create uses a temp file plus hard link, so readers never see a partial file.

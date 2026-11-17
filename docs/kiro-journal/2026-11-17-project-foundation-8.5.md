## 2026-11-17: project-foundation task 8.5 Run the Vite load check
- Kiro features: specs (task 8.5 and design R4 defined the build check and the fallback); steering (`tech.md` gave the exact-pin rule, the LF rule, and the `.ts` import rule for spikes); hooks (the kiro-journal `PreTaskExec` hook produced this entry).
- PBT catches: none.
- Notes: the build exited 0 with and without `vite-plugin-wasm`, and both runs emitted the `.wasm` asset. Typecheck needed a cast on the plugin's CJS default import.
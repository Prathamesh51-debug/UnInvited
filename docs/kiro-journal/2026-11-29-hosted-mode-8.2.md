## 2026-11-29: hosted-mode task 8.2 Gateway panel, ephemeral banner, and demo toggle
- Kiro features: specs (requirements, design, and the 8.1 `HOSTED_ROUTES` table fixed the routes and props to extend); steering (tech.md conventions, no inline styles, axe at two widths).
- PBT catches: none (no property test in this task).
- Notes: the changeling toggle lives in the new Gateway tab, not in ToolsView; 6.4 must provide `POST /api/ws/demo` and `PUT /api/ws/demo/changeling`.

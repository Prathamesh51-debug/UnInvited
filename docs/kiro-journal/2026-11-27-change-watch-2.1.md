## 2026-11-27: change-watch task 2.1 Implement generic, Slack, and Discord payload builders
- Kiro features: spec (requirements/design/tasks) fixed the WebhookPayload field set and function signatures; steering (security invariant 13) shaped the "payload fields only" rule.
- PBT catches: none (property test is task 2.2).
- Notes: Slack and Discord values are escaped (entities, markdown, mentions, autolinks); Discord also sends allowed_mentions.parse = [].

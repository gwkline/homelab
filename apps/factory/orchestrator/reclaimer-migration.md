# Reclaimer decision port

`@homelab/domain/factory-reclaimer` is a pure, typed plan for the decisions in `run-reclaimer.sh`. It preserves configured repository order and the oldest-updated-first order returned by the candidate query, excludes issues already stuck, queued, in progress, or attached to a draft PR, checks for an open `code-pr` PR before comments, and chooses at most one action per tick. Unavailable reads are explicit and skip the affected candidate or repository. Marker attempts, timestamp parsing fallback, cooldown hours, and the attempt limit retain the shell behavior.

The CronJob launches the Effect runtime with `node /orch/reclaimer.mjs`. The runtime uses the planner to drive the existing GitHub CLI calls, checks candidates one at a time and stops after the first action. It does not claim issues or retry writes; GitHub labels remain the ledger. The offline fixtures exercise the retained shell launcher with stubbed `gh` and a fixed UTC clock.

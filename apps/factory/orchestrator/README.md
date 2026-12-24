# Factory orchestrator migration helpers

`@homelab/domain/factory-helpers` ports two pure helpers from the shell implementation: `factory_marker_body` in `marker.sh` and `classify_checks` in `apps/factory/lib/factory.sh`. Offline Vitest fixtures compare the typed implementation with the current shell and jq helpers, including marker bytes, optional rows, jq fallback behavior, classification precedence, and malformed input.

This is a parity port only. The orchestrator and other Factory callers still source the shell helpers; no runtime caller has switched to TypeScript. A future cutover must wire the typed functions into each caller before removing the shell definitions. Factory label values remain defined by `apps/factory/lib/labels.json` and consumed through the existing `FactoryLabel` contract; this port adds no second label list, service, or live GitHub operation.

The same pure module also ports `factory_protected_paths`, `verify_for`, and `factory_medic_marker`. Their tests compare exact output against the sourced shell functions; returned verification commands are strings and are never executed by the port.

The orchestrator image runs the Effect knowledge-context CLI through the existing `sh /orch/knowledge-context.sh <owner/name> <issue.json> <out.json>` launcher. The CLI writes a knowledge record even when retrieval is disabled or unavailable. Run the local retrieval fixtures with `npm test -w apps/factory/orchestrator`.

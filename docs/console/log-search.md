# Console Logs

Open **Logs** from the sidebar or Ctrl+K. Search the last hour of logs from `agents` and `sandbox` (the namespaces already open to Console pod logs). Leave filters blank to search both namespaces. Service matches Alloy's exact `workload` label or, if absent, the container name. Log text is a case-sensitive literal substring, not raw LogQL. Searches return up to 100 entries, newest first.

The authenticated same-origin `/rpc/logs` WebSocket builds bounded, read-only Loki requests server-side. Neither queries nor results go into Console URLs or browser storage. Console applies its existing pod-log redactor before displaying any lines, and only returns lines that still match the text filter after redaction and display truncation. Redaction is best effort. The fixture entry supplies synthetic logs and does not contact Loki.

Set `CONSOLE_LOKI_URL` to Loki's HTTP(S) origin. The home Console Deployment uses `http://loki.agents.svc.cluster.local:3100`; the browser never connects directly. The deployer rolls out the Deployment, but an operator must separately apply the updated Loki ingress and Console egress NetworkPolicies from `deploy/loki/base` and `deploy/console/base`.

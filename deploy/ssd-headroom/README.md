# SSD headroom alarm

A cluster CronJob reads aggregate kubelet volume statistics from VictoriaMetrics; it never mounts or reads the workload's files. The two selected claims share one filesystem: it uses the lower value, never their sum. Missing, stale or inconsistent samples are unknown. Warning is below 45 GiB, critical below 30 GiB, and recovery requires at least 47 GiB. Repeated active alerts are limited to hourly; a failed delivery is retried on the next run. The 22/25/20 GiB workload guards are unchanged.

The destination is the existing `agents/grafana-ntfy` Secret; the URL is never logged or committed. The app validates HTTPS and the expected host. A broker acceptance/readback does not prove the owner's device received it. The alert has no cleanup authority. If the scheduler, metrics, cluster or outbound network is down it may be unable to send; an independent externally hosted deadman remains necessary. Job failure should be monitored separately.

## Deployment

This component is not a deployer target. Before deploying, check live state and the runbook, do a server-side dry run and assess the exact network-policy changes. The selector additions to the existing API and VictoriaMetrics policies must be applied without overwriting unrelated live policy rules. Apply the alert base only once its dedicated egress and API/metrics policies are in place; read back the `work-ssd-headroom` CronJob, state ConfigMap, Role and policy. The first scheduled Job must succeed and its state timestamp advance. For a deliberate end-to-end test, create a separate Job from the CronJob with `--test-alert` and no owner reference. Confirm the notification broker readback and device subscription; do not echo the destination.

## Remediation

Do not delete source, worktrees, ignored files, sessions, credentials, unpushed commits or lock files. Age alone and missing command output are not deletion evidence. Stop new heavy work first. Any cleanup must be separately authorized and limited to verified-regenerable caches, holding the existing lock while verifying active processes and measuring actual free bytes. No automatic pruning is part of this component. Remove the CronJob only with a coordinated replacement; retain state until the replacement is verified.

The currently installed alarm is an emergency live bridge; the initial reference script is JavaScript and should be ported to the repository's typed Effect/TypeScript runtime as described in #1011. Its scheduled evaluator and test were exercised live, but that is not proof of operation after total cluster loss.

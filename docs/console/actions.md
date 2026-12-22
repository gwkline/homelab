# Console actions

Console still uses its existing read-only Kubernetes account for views and logs. A separate `agents/console-actions` Deployment uses a scoped writer account with no Secret grants, via an internal Service that admits only Console. No tailnet Ingress points at the executor. The proxy checks Tailscale identity and same-origin headers; the executor repeats the identity check and ignores identity headers sent inside RPC frames.

An operator must first apply the reviewed Console base (including the admission policies and bindings, Service, NetworkPolicies and RBAC). The deployer only applies the Deployment objects from the base. Then create `agents/console-action-actors` with an `actors` key containing the comma-separated aliases from `console-auth/users` (the names on the left of the equals sign). Roll the executor when the actor config changes. An absent or empty list grants no action access. A read-only Console viewer can still read Activity.

- Deployments and StatefulSets in `agents` and `work`: restart the rollout or change the replica count (including zero). A suspended rollout or a StatefulSet that updates only on deletion is not restartable from Console.
- Pods in `agents`, `work` and `sandbox`: delete a specific observed UID. Kubernetes may replace a managed pod; Console does not recreate a standalone pod.
- Jobs and CronJobs in `sandbox`: rerun a terminally failed job, start a separate run from an existing schedule, or suspend/resume the schedule. Credential-dependent job templates are not eligible for manual runs. Running a schedule manually does not enforce its concurrency policy.
- Console and Factory targets are excluded. The deployer may restore Git-managed replica counts; for durable configuration changes, change Git.

The executor appends immutable, credential-free audit ConfigMaps into the dedicated `console-audit` namespace. Its role can create and list entries, not alter or remove them. Activity shows up to 100 recent records. An action is not attempted without a durable request record; if a request has no outcome record, check the object before retrying. Do not treat an accepted action as a finished rollout or a successful run. Include the audit namespace in cluster backups if those records must survive loss of the cluster.

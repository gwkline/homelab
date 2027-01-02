import { Schema } from "effect";

export const WorkloadKind = Schema.Literals([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
]);
export type WorkloadKind = typeof WorkloadKind.Type;

export const ServiceIdentity = Schema.Struct({
  kind: WorkloadKind,
  name: Schema.String,
  namespace: Schema.String,
});
export type ServiceIdentity = typeof ServiceIdentity.Type;

export const serviceId = ({ kind, name, namespace }: ServiceIdentity) =>
  `${namespace}/${kind}/${name}`;

const workload = (
  namespace: string,
  kind: WorkloadKind,
  name: string
): ServiceIdentity => ({ kind, name, namespace });

export const services = {
  alloy: workload("agents", "StatefulSet", "alloy"),
  backupAlerts: workload("agents", "Deployment", "backup-alerts"),
  chatModel: workload("agents", "Deployment", "chat-model"),
  console: workload("agents", "Deployment", "console"),
  consoleActions: workload("agents", "Deployment", "console-actions"),
  emailClassifier: workload("email-agent", "Deployment", "email-classifier"),
  executor: workload("agents", "StatefulSet", "executor"),
  hermes: workload("agents", "StatefulSet", "hermes"),
  knowledgeEmbedder: workload("agents", "Deployment", "knowledge-embedder"),
  knowledgeIngest: workload("agents", "Deployment", "knowledge-ingest"),
  knowledgeRetrieval: workload("agents", "Deployment", "knowledge-retrieval"),
  kubeStateMetrics: workload("agents", "Deployment", "kube-state-metrics"),
  loki: workload("agents", "StatefulSet", "loki"),
  t3code: workload("agents", "StatefulSet", "t3code"),
  t3codeDesktop: workload("agents", "StatefulSet", "t3code-desktop"),
  victoriametrics: workload("agents", "StatefulSet", "victoriametrics"),
  workT3code: workload("work", "StatefulSet", "work-t3code"),
  workT3codeDesktop: workload("work", "StatefulSet", "work-t3code-desktop"),
} as const;

// Workloads that stay listed when nothing reports them. Add or remove one
// together with its manifests; metrics history never decides membership.
export const expectedServices: readonly ServiceIdentity[] =
  Object.values(services);

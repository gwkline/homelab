import {
  boardUrl,
  consoleListener,
} from "../../apps/console-board/listeners.ts";
import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import { boardManifests } from "./board-manifests.ts";
import { overviewEvidenceManifests } from "./overview-evidence-manifests.ts";

const haScheduling = (app: "console" | "console-actions") =>
  ({
    tolerations: [
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/not-ready",
        operator: "Exists",
        tolerationSeconds: 30,
      },
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/unreachable",
        operator: "Exists",
        tolerationSeconds: 30,
      },
    ],
    topologySpreadConstraints: [
      {
        labelSelector: { matchLabels: { app } },
        maxSkew: 1,
        topologyKey: "kubernetes.io/hostname",
        whenUnsatisfiable: "ScheduleAnyway",
      },
    ],
  }) as const;

const disruptionBudget = (app: "console" | "console-actions") =>
  ({
    apiVersion: "policy/v1",
    kind: "PodDisruptionBudget",
    metadata: { name: app, namespace: "agents" },
    spec: {
      maxUnavailable: 1,
      selector: { matchLabels: { app } },
      unhealthyPodEvictionPolicy: "AlwaysAllow",
    },
  }) as const;

const publisherName = "console-fleet-snapshot-publisher";
const publisher = { name: publisherName, namespace: "agents" };
const publisherSubject = { kind: "ServiceAccount", ...publisher };
const rbac = "rbac.authorization.k8s.io/v1";

export const manifests = {
  "action-admission.yaml": [
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: { name: "console-action-records" },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.namespace == 'console-audit' && request.userInfo.username in ['system:serviceaccount:agents:console-actions', 'system:serviceaccount:agents:console']",
            name: "console-record-writers",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: [""],
              apiVersions: ["v1"],
              operations: ["CREATE"],
              resources: ["configmaps"],
            },
          ],
        },
        validations: [
          {
            expression: `object.?immutable.orValue(false) && !has(object.binaryData) && !has(object.metadata.ownerReferences) && !has(object.metadata.finalizers) &&
has(object.metadata.labels) && size(object.metadata.labels) == 1 && has(object.data) && size(object.data) == 1 &&
((object.metadata.labels[?'homelab.gwkline.io/console-audit'].orValue('') == 'true' && 'entry' in object.data) ||
 (request.userInfo.username == 'system:serviceaccount:agents:console-actions' &&
  object.metadata.labels[?'homelab.gwkline.io/model-feedback'].orValue('') == 'true' &&
  object.metadata.name.matches('^model-feedback-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') &&
  'example' in object.data))`,
            message:
              "Console record writers may only append immutable audit entries or executor-owned model feedback.",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: { name: "console-action-records" },
      spec: {
        policyName: "console-action-records",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-templates",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions'",
            name: "console-executor",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["apps"],
              apiVersions: ["v1"],
              operations: ["UPDATE"],
              resources: ["deployments", "statefulsets"],
            },
            {
              apiGroups: ["batch"],
              apiVersions: ["v1"],
              operations: ["UPDATE"],
              resources: ["cronjobs"],
            },
          ],
        },
        validations: [
          {
            expression: `request.resource.group == 'apps'
  ? object.spec.template.spec == oldObject.spec.template.spec &&
    object.spec.template.metadata.labels == oldObject.spec.template.metadata.labels
  : object.spec.jobTemplate == oldObject.spec.jobTemplate`,
            message: "Console actions cannot change workload templates.",
          },
          {
            expression: `request.resource.group != 'apps' || ['revision', 'history', 'synced-at', 'synced-revision', 'synced-hash', 'hash', 'rollback-id', 'intent'].all(key,
  object.metadata.?annotations.orValue({})[?'deployer.homelab/' + key] ==
  oldObject.metadata.?annotations.orValue({})[?'deployer.homelab/' + key])`,
            message: "Console actions cannot rewrite deployer history.",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-templates",
      },
      spec: {
        policyName: "console-actions-templates",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-rollback-request",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions' && request.namespace == 'agents' && request.name == 'deployer-rollback'",
            name: "rollback-queue",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: [""],
              apiVersions: ["v1"],
              operations: ["UPDATE"],
              resources: ["configmaps"],
            },
          ],
        },
        validations: [
          {
            expression:
              "object.metadata.?labels == oldObject.metadata.?labels && object.metadata.?annotations == oldObject.metadata.?annotations && object.metadata.?finalizers == oldObject.metadata.?finalizers && object.metadata.?ownerReferences == oldObject.metadata.?ownerReferences && object.?immutable == oldObject.?immutable && object.?binaryData == oldObject.?binaryData && object.data.all(k, k in ['request', 'outcome']) && object.data.?outcome == oldObject.?data.orValue({}).?outcome && 'request' in object.data",
            message: "Console actions may only submit a rollback request.",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-rollback-request",
      },
      spec: {
        policyName: "console-actions-rollback-request",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-jobs",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions' && request.namespace != 'database'",
            name: "console-executor",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["batch"],
              apiVersions: ["v1"],
              operations: ["CREATE"],
              resources: ["jobs"],
            },
          ],
        },
        validations: [
          {
            expression:
              "(!has(variables.pod.serviceAccountName) || variables.pod.serviceAccountName == 'default') && has(variables.pod.automountServiceAccountToken) && !variables.pod.automountServiceAccountToken && (!has(variables.pod.imagePullSecrets) || size(variables.pod.imagePullSecrets) == 0) && (!has(variables.pod.volumes) || variables.pod.volumes.all(v, has(v.emptyDir) || has(v.configMap) || has(v.downwardAPI)))",
            message:
              "Console can run only jobs that do not use service accounts or credential volumes.",
          },
          {
            expression: `variables.pod.containers.all(c,
  (!has(c.envFrom) || c.envFrom.all(e, !has(e.secretRef))) &&
  (!has(c.env) || c.env.all(e, !has(e.valueFrom) || !has(e.valueFrom.secretKeyRef)))) &&
(!has(variables.pod.initContainers) || variables.pod.initContainers.all(c,
  (!has(c.envFrom) || c.envFrom.all(e, !has(e.secretRef))) &&
  (!has(c.env) || c.env.all(e, !has(e.valueFrom) || !has(e.valueFrom.secretKeyRef)))))`,
            message:
              "Console cannot run jobs using secret environment variables.",
          },
          {
            expression: `!has(object.spec.template.metadata.labels) ||
  object.spec.template.metadata.labels.all(k, !k.startsWith('factory.gwkline.io/'))`,
            message: "Console cannot create Factory jobs.",
          },
        ],
        variables: [
          {
            expression: "object.spec.template.spec",
            name: "pod",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-jobs",
      },
      spec: {
        policyName: "console-actions-jobs",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-database-jobs",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions' && request.namespace == 'database'",
            name: "console-executor",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["batch"],
              apiVersions: ["v1"],
              operations: ["CREATE"],
              resources: ["jobs"],
            },
          ],
        },
        validations: [
          {
            expression:
              "(variables.action == 'pg-backup' && object.metadata.name.matches('^pg-backup-now-[0-9a-f-]{36}$')) || (variables.action == 'pg-restore-drill' && object.metadata.name.matches('^pg-restore-drill-[0-9a-f-]{36}$')) || (variables.action == 'pg-backup-cleanup' && object.metadata.name.matches('^pg-backup-cleanup-[0-9a-f-]{36}$'))",
            message:
              "Console may only start one of the designated database jobs.",
          },
        ],
        variables: [
          {
            expression:
              "object.metadata.?labels.orValue({})[?'homelab.gwkline.io/storage-action'].orValue('')",
            name: "action",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-database-jobs",
      },
      spec: {
        policyName: "console-actions-database-jobs",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-database-job-template",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions' && request.namespace == 'database'",
            name: "console-executor",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["batch"],
              apiVersions: ["v1"],
              operations: ["CREATE"],
              resources: ["jobs"],
            },
          ],
        },
        paramKind: {
          apiVersion: "batch/v1",
          kind: "CronJob",
        },
        validations: [
          {
            expression: `object.spec.template.spec == variables.template.spec.template.spec && object.spec.template.metadata.?annotations.orValue({}) ==
  variables.template.spec.template.metadata.?annotations.orValue({}) &&
variables.expectedPodLabels.all(k, k in variables.podLabels && variables.podLabels[k] == variables.expectedPodLabels[k]) && variables.podLabels.all(k, k in variables.expectedPodLabels ||
  k in ['batch.kubernetes.io/controller-uid', 'batch.kubernetes.io/job-name', 'controller-uid', 'job-name'])`,
            message:
              "A Console database Job must use the reviewed pod template.",
          },
          {
            expression:
              "object.spec.parallelism == variables.template.spec.?parallelism.orValue(1) && object.spec.completions == variables.template.spec.?completions.orValue(1) && object.spec.completionMode == 'NonIndexed' && object.spec.?podReplacementPolicy.orValue('TerminatingOrFailed') == 'TerminatingOrFailed' && object.spec.?backoffLimit == variables.template.spec.?backoffLimit && object.spec.?activeDeadlineSeconds == variables.template.spec.?activeDeadlineSeconds && object.spec.?ttlSecondsAfterFinished == variables.template.spec.?ttlSecondsAfterFinished && !object.spec.?manualSelector.orValue(false) && !object.spec.?suspend.orValue(false) && !has(object.spec.managedBy) && !has(object.spec.podFailurePolicy) && !has(object.spec.successPolicy)",
            message:
              "Console cannot change the limits or management of database jobs.",
          },
          {
            expression:
              "!has(object.metadata.ownerReferences) && !has(object.metadata.finalizers) && object.metadata.?annotations.orValue({}) == variables.template.metadata.?annotations.orValue({}) && variables.expectedLabels.all(k, k in variables.jobLabels && variables.jobLabels[k] == variables.expectedLabels[k]) && variables.jobLabels.all(k, k in variables.expectedLabels || k == 'homelab.gwkline.io/storage-action')",
            message:
              "Console cannot attach extra automation or owners to database jobs.",
          },
        ],
        variables: [
          {
            expression: "params.spec.jobTemplate",
            name: "template",
          },
          {
            expression:
              "variables.template.spec.template.metadata.?labels.orValue({})",
            name: "expectedPodLabels",
          },
          {
            expression: "object.spec.template.metadata.?labels.orValue({})",
            name: "podLabels",
          },
          {
            expression: "variables.template.metadata.?labels.orValue({})",
            name: "expectedLabels",
          },
          {
            expression: "object.metadata.labels",
            name: "jobLabels",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-trigger-backup",
      },
      spec: {
        matchResources: {
          objectSelector: {
            matchLabels: {
              "homelab.gwkline.io/storage-action": "pg-backup",
            },
          },
        },
        paramRef: {
          name: "pg-backup",
          namespace: "database",
          parameterNotFoundAction: "Deny",
        },
        policyName: "console-actions-database-job-template",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-restore-drill",
      },
      spec: {
        matchResources: {
          objectSelector: {
            matchLabels: {
              "homelab.gwkline.io/storage-action": "pg-restore-drill",
            },
          },
        },
        paramRef: {
          name: "pg-restore-drill",
          namespace: "database",
          parameterNotFoundAction: "Deny",
        },
        policyName: "console-actions-database-job-template",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-cleanup-backup",
      },
      spec: {
        matchResources: {
          objectSelector: {
            matchLabels: {
              "homelab.gwkline.io/storage-action": "pg-backup-cleanup",
            },
          },
        },
        paramRef: {
          name: "pg-backup-cleanup",
          namespace: "database",
          parameterNotFoundAction: "Deny",
        },
        policyName: "console-actions-database-job-template",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-expand-backup",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions'",
            name: "console-executor",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: [""],
              apiVersions: ["v1"],
              operations: ["UPDATE"],
              resources: ["persistentvolumeclaims"],
            },
          ],
        },
        validations: [
          {
            expression:
              "request.namespace == 'database' && request.name == 'pg-backup' && object.metadata.?labels == oldObject.metadata.?labels && object.metadata.?annotations == oldObject.metadata.?annotations && object.metadata.?finalizers == oldObject.metadata.?finalizers && object.metadata.?ownerReferences == oldObject.metadata.?ownerReferences && object.spec.?accessModes == oldObject.spec.?accessModes && object.spec.?dataSource == oldObject.spec.?dataSource && object.spec.?dataSourceRef == oldObject.spec.?dataSourceRef && object.spec.?selector == oldObject.spec.?selector && object.spec.?storageClassName == oldObject.spec.?storageClassName && object.spec.?volumeAttributesClassName == oldObject.spec.?volumeAttributesClassName && object.spec.?volumeMode == oldObject.spec.?volumeMode && object.spec.?volumeName == oldObject.spec.?volumeName && variables.resources.?limits == variables.previousResources.?limits && variables.resources.requests.all(k, k == 'storage') && quantity(variables.resources.requests.storage).isGreaterThan(quantity(variables.previousResources.requests.storage))",
            message:
              "Console can only increase the requested storage of the backup claim.",
          },
        ],
        variables: [
          {
            expression: "dyn(object.spec.resources)",
            name: "resources",
          },
          {
            expression: "dyn(oldObject.spec.resources)",
            name: "previousResources",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-expand-backup",
      },
      spec: {
        policyName: "console-actions-expand-backup",
        validationActions: ["Deny"],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: {
        name: "console-actions-external-secrets",
      },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.userInfo.username == 'system:serviceaccount:agents:console-actions'",
            name: "console-executor",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["external-secrets.io"],
              apiVersions: ["v1"],
              operations: ["UPDATE"],
              resources: ["externalsecrets"],
            },
          ],
        },
        validations: [
          {
            expression:
              "object.spec == oldObject.spec && object.metadata.?labels == oldObject.metadata.?labels && object.metadata.?finalizers == oldObject.metadata.?finalizers && object.metadata.?ownerReferences == oldObject.metadata.?ownerReferences && 'force-sync' in variables.annotations && variables.annotations.all(key, key == 'force-sync' || (key in variables.previousAnnotations && variables.annotations[key] == variables.previousAnnotations[key])) && variables.previousAnnotations.all(key, key == 'force-sync' || key in variables.annotations)",
            message:
              "Console may only change the force-sync annotation on an ExternalSecret.",
          },
        ],
        variables: [
          {
            expression: "object.metadata.?annotations.orValue({})",
            name: "annotations",
          },
          {
            expression: "oldObject.metadata.?annotations.orValue({})",
            name: "previousAnnotations",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: {
        name: "console-actions-external-secrets",
      },
      spec: {
        policyName: "console-actions-external-secrets",
        validationActions: ["Deny"],
      },
    },
  ],
  "action-rbac.yaml": [
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "console-actions-external-secrets",
      },
      rules: [
        {
          apiGroups: ["external-secrets.io"],
          resources: ["externalsecrets"],
          verbs: ["get", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-external-secrets",
        namespace: "agents",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-external-secrets",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-external-secrets",
        namespace: "database",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-external-secrets",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-external-secrets",
        namespace: "sandbox",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-external-secrets",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-external-secrets",
        namespace: "tailscale",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-external-secrets",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-external-secrets",
        namespace: "work",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-external-secrets",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "console-actions-apps",
      },
      rules: [
        {
          apiGroups: ["apps"],
          resources: ["deployments", "statefulsets"],
          verbs: ["get", "patch"],
        },
        {
          apiGroups: ["apps"],
          resources: ["deployments/scale", "statefulsets/scale"],
          verbs: ["patch"],
        },
        {
          apiGroups: [""],
          resources: ["pods"],
          verbs: ["delete"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-apps",
        namespace: "agents",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-apps",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "console-knowledge-audit",
        namespace: "console-audit",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["configmaps"],
          verbs: ["create"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-knowledge-audit",
        namespace: "console-audit",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "console-knowledge-audit",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-apps",
        namespace: "work",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-apps",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "console-actions-deployer",
        namespace: "agents",
      },
      rules: [
        {
          apiGroups: ["batch"],
          resourceNames: ["deployer"],
          resources: ["cronjobs"],
          verbs: ["get", "patch"],
        },
        {
          apiGroups: [""],
          resourceNames: ["deployer-rollback"],
          resources: ["configmaps"],
          verbs: ["get", "patch"],
        },
        {
          apiGroups: ["coordination.k8s.io"],
          resourceNames: [
            "console-actions-deployer",
            "console-actions-storage",
          ],
          resources: ["leases"],
          verbs: ["get", "update"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-deployer",
        namespace: "agents",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "console-actions-deployer",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "console-actions-batch",
        namespace: "sandbox",
      },
      rules: [
        {
          apiGroups: ["batch"],
          resources: ["cronjobs"],
          verbs: ["get", "patch"],
        },
        {
          apiGroups: ["batch"],
          resources: ["jobs"],
          verbs: ["get", "create"],
        },
        {
          apiGroups: [""],
          resources: ["pods"],
          verbs: ["delete"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-batch",
        namespace: "sandbox",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "console-actions-batch",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "console-actions-backup",
        namespace: "database",
      },
      rules: [
        {
          apiGroups: ["batch"],
          resourceNames: ["pg-backup", "pg-restore-drill", "pg-backup-cleanup"],
          resources: ["cronjobs"],
          verbs: ["get"],
        },
        {
          apiGroups: ["batch"],
          resources: ["jobs"],
          verbs: ["create", "list"],
        },
        {
          apiGroups: [""],
          resourceNames: ["pg-backup"],
          resources: ["persistentvolumeclaims"],
          verbs: ["get", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-backup",
        namespace: "database",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "console-actions-backup",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "console-actions-storage-class",
      },
      rules: [
        {
          apiGroups: ["storage.k8s.io"],
          resources: ["storageclasses"],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: {
        name: "console-actions-storage-class",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-actions-storage-class",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "console-actions-audit",
        namespace: "console-audit",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["configmaps"],
          verbs: ["create", "list"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-actions-audit",
        namespace: "console-audit",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "console-actions-audit",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console-actions",
          namespace: "agents",
        },
      ],
    },
  ],
  "actions.yaml": [
    {
      apiVersion: "coordination.k8s.io/v1",
      kind: "Lease",
      metadata: { name: "console-actions-deployer", namespace: "agents" },
    },
    {
      apiVersion: "coordination.k8s.io/v1",
      kind: "Lease",
      metadata: { name: "console-actions-storage", namespace: "agents" },
    },
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/enforce": "restricted",
        },
        name: "console-audit",
      },
    },
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "console-actions",
        namespace: "agents",
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: "console-actions",
        namespace: "agents",
      },
      spec: {
        replicas: 2,
        selector: {
          matchLabels: {
            app: "console-actions",
          },
        },
        template: {
          metadata: {
            labels: {
              app: "console-actions",
            },
          },
          spec: {
            automountServiceAccountToken: true,
            containers: [
              {
                env: [
                  {
                    name: "CONSOLE_ACTION_EXECUTOR_ONLY",
                    value: "true",
                  },
                  {
                    name: "CONSOLE_HERMES_URL",
                    value:
                      "http://hermes-desktop-api.hermes-desktop.svc.cluster.local:8642",
                  },
                  {
                    name: "CONSOLE_HERMES_API_KEY",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "hermes-desktop-console-api",
                        optional: false,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_ACTION_ACTORS",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "actors",
                        name: "console-action-actors",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_AUTH_DIR",
                    value: "/secrets-console-auth",
                  },
                  {
                    name: "CONSOLE_TRUST_TAILNET_LOGIN",
                    value: "true",
                  },
                  {
                    name: "NODE_EXTRA_CA_CERTS",
                    value:
                      "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
                  },
                ],
                image: "ghcr.io/gwkline/homelab/console:latest",
                name: "console-actions",
                ports: [
                  {
                    containerPort: 8789,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                },
                resources: {
                  limits: {
                    memory: "256Mi",
                  },
                  requests: {
                    cpu: "25m",
                    memory: "64Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                },
                volumeMounts: [
                  {
                    mountPath: "/secrets-console-auth",
                    name: "console-auth",
                    readOnly: true,
                  },
                ],
              },
            ],
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            serviceAccountName: "console-actions",
            ...haScheduling("console-actions"),
            volumes: [
              {
                name: "console-auth",
                secret: {
                  items: [
                    {
                      key: "users",
                      path: "users",
                    },
                  ],
                  optional: true,
                  secretName: "console-auth",
                },
              },
            ],
          },
        },
      },
    },
    disruptionBudget("console-actions"),
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "console-actions",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 8789,
            targetPort: "http",
          },
        ],
        selector: {
          app: "console-actions",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-actions",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 8789,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "console-actions",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "console-actions",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 8642,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "hermes",
                  },
                },
              },
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "hermes-desktop",
                  },
                },
                podSelector: {
                  matchLabels: {
                    app: "hermes-desktop",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 53,
                protocol: "UDP",
              },
              {
                port: 53,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "kube-system",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "k8s-app": "kube-dns",
                  },
                },
              },
            ],
          },
        ],
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "console",
                  },
                },
              },
            ],
            ports: [
              {
                port: 8789,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console-actions",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
  ],
  "board.yaml": boardManifests,
  "deployment.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: "console",
        namespace: "agents",
      },
      spec: {
        replicas: 2,
        selector: {
          matchLabels: {
            app: "console",
          },
        },
        template: {
          metadata: {
            labels: {
              app: "console",
            },
          },
          spec: {
            automountServiceAccountToken: true,
            containers: [
              {
                env: [
                  {
                    name: "NODE_EXTRA_CA_CERTS",
                    value:
                      "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
                  },
                  {
                    name: "CONSOLE_BOARD_URL",
                    value: boardUrl(consoleListener.port),
                  },
                  {
                    name: "CONSOLE_AUTH_DIR",
                    value: "/secrets-console-auth",
                  },
                  {
                    name: "CONSOLE_FLEET_SNAPSHOT_PATH",
                    value: "/var/run/console-fleet/fleet-snapshot.json",
                  },
                  {
                    name: "CONSOLE_OVERVIEW_EVIDENCE_PATH",
                    value: "/overview-evidence/overview-evidence.json",
                  },
                  {
                    name: "CONSOLE_EXECUTOR_HEALTH_ENABLED",
                    value: "false",
                  },
                  {
                    name: "CONSOLE_TRUST_TAILNET_LOGIN",
                    value: "true",
                  },
                  {
                    name: "CONSOLE_TAILNET_NAME",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "tailnet-name",
                        name: "tailnet-env",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_ACTION_EXECUTOR",
                    value:
                      "http://console-actions.agents.svc.cluster.local:8789/rpc/actions",
                  },
                  {
                    name: "CONSOLE_ACTION_ACTORS",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "actors",
                        name: "console-action-actors",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_LOKI_URL",
                    value: "http://loki.agents.svc.cluster.local:3100",
                  },
                  {
                    name: "CONSOLE_KNOWLEDGE_API_BASE",
                    value:
                      "http://knowledge-retrieval-http.agents.svc.cluster.local:3000",
                  },
                  {
                    name: "CONSOLE_KNOWLEDGE_NAMESPACE",
                    value: "personal",
                  },
                  {
                    name: "CONSOLE_ASK_MODEL_URL",
                    value:
                      "http://chat-model.agents.svc.cluster.local:8080/v1/chat/completions",
                  },
                  {
                    name: "CONSOLE_ASK_MODEL",
                    value: "qwen3:8b",
                  },
                  {
                    name: "CONSOLE_ASK_TIMEOUT_SECONDS",
                    value: "90",
                  },
                  {
                    name: "CONSOLE_ASK_MAX_STEPS",
                    value: "6",
                  },
                  {
                    name: "CONSOLE_ASK_STEP_TIMEOUT_SECONDS",
                    value: "45",
                  },
                  {
                    name: "CONSOLE_ASK_TOOL_TIMEOUT_SECONDS",
                    value: "20",
                  },
                  {
                    name: "CONSOLE_ASK_EXECUTOR_TOOLS",
                    value: "",
                  },
                  {
                    name: "CONSOLE_ASK_MUTATING_TOOLS",
                    value: "false",
                  },
                  {
                    name: "EXECUTOR_MCP_URL",
                    value: "http://executor.agents.svc:8080/mcp",
                  },
                  {
                    name: "EXECUTOR_CLIENT_ID",
                    value: "console",
                  },
                  {
                    name: "EXECUTOR_CLIENT_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "console-executor-token",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_MODELS_EMAIL_URL",
                    value:
                      "http://email-classifier.email-agent.svc.cluster.local",
                  },
                  {
                    name: "CONSOLE_TRAINING_DATABASE_URL",
                    valueFrom: {
                      secretKeyRef: {
                        key: "database-url",
                        name: "console-training",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_TRAINING_RELEASE_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "console-training-release",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CONSOLE_KNOWLEDGE_API_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "knowledge-search-token",
                        optional: true,
                      },
                    },
                  },
                ],
                envFrom: [
                  {
                    configMapRef: {
                      name: "console-voice-endpoints",
                      optional: true,
                    },
                  },
                  {
                    configMapRef: {
                      name: "console-ask-mac",
                      optional: true,
                    },
                  },
                  {
                    configMapRef: {
                      name: "console-training",
                      optional: true,
                    },
                  },
                ],
                image: "ghcr.io/gwkline/homelab/console:latest",
                livenessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                },
                name: "console",
                ports: [
                  {
                    containerPort: 8788,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/readyz",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                resources: {
                  limits: {
                    memory: "512Mi",
                  },
                  requests: {
                    cpu: "50m",
                    memory: "128Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 5,
                },
                volumeMounts: [
                  {
                    mountPath: "/secrets-console-auth",
                    name: "console-auth",
                    readOnly: true,
                  },
                  {
                    mountPath: "/var/run/console-fleet",
                    name: "fleet-snapshot",
                    readOnly: true,
                  },
                  {
                    mountPath: "/overview-evidence",
                    name: "overview-evidence",
                    readOnly: true,
                  },
                ],
              },
            ],
            priorityClassName: "homelab-platform",
            securityContext: {
              fsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            serviceAccountName: "console",
            ...haScheduling("console"),
            volumes: [
              {
                configMap: { name: "console-fleet-snapshot", optional: true },
                name: "fleet-snapshot",
              },
              {
                configMap: {
                  name: "console-overview-evidence",
                  optional: true,
                },
                name: "overview-evidence",
              },
              {
                name: "console-auth",
                projected: {
                  sources: [
                    {
                      secret: {
                        items: [
                          {
                            key: "users",
                            path: "users",
                          },
                        ],
                        name: "console-auth",
                        optional: true,
                      },
                    },
                    {
                      secret: {
                        items: [
                          {
                            key: "tokens",
                            path: "tokens",
                          },
                        ],
                        name: "console-tool-auth",
                        optional: true,
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  ],
  "externalsecret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "console-auth",
        namespace: "agents",
      },
      spec: {
        data: [
          {
            remoteRef: {
              key: "console-auth/users",
            },
            secretKey: "users",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: {
          kind: "ClusterSecretStore",
          name: "onepassword",
        },
        target: {
          creationPolicy: "Owner",
          name: "console-auth",
          template: {
            data: {
              users: "{{ .users | trim }}",
            },
            engineVersion: "v2",
          },
        },
      },
    },
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "console-tool-auth",
        namespace: "agents",
      },
      spec: {
        data: [
          {
            remoteRef: {
              key: "console-tool-auth/tokens",
            },
            secretKey: "tokens",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: {
          kind: "ClusterSecretStore",
          name: "onepassword",
        },
        target: {
          creationPolicy: "Owner",
          name: "console-tool-auth",
        },
      },
    },
  ],
  "fleet-publisher.yaml": [
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "console-fleet-snapshot", namespace: "agents" },
    },
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: publisher,
    },
    {
      apiVersion: rbac,
      kind: "ClusterRole",
      metadata: { name: publisherName },
      rules: [
        {
          apiGroups: [""],
          resources: [
            "nodes",
            "pods",
            "services",
            "persistentvolumes",
            "persistentvolumeclaims",
          ],
          verbs: ["list"],
        },
        {
          apiGroups: ["apps"],
          resources: ["deployments", "replicasets", "statefulsets"],
          verbs: ["list"],
        },
        {
          apiGroups: ["discovery.k8s.io"],
          resources: ["endpointslices"],
          verbs: ["list"],
        },
        {
          apiGroups: ["networking.k8s.io"],
          resources: ["ingresses"],
          verbs: ["list"],
        },
      ],
    },
    {
      apiVersion: rbac,
      kind: "ClusterRoleBinding",
      metadata: { name: publisherName },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: publisherName,
      },
      subjects: [publisherSubject],
    },
    {
      apiVersion: rbac,
      kind: "Role",
      metadata: { name: publisherName, namespace: "kube-node-lease" },
      rules: [
        {
          apiGroups: ["coordination.k8s.io"],
          resources: ["leases"],
          verbs: ["list"],
        },
      ],
    },
    {
      apiVersion: rbac,
      kind: "RoleBinding",
      metadata: { name: publisherName, namespace: "kube-node-lease" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: publisherName,
      },
      subjects: [publisherSubject],
    },
    {
      apiVersion: rbac,
      kind: "Role",
      metadata: publisher,
      rules: [
        {
          apiGroups: [""],
          resourceNames: ["console-fleet-snapshot"],
          resources: ["configmaps"],
          verbs: ["patch"],
        },
      ],
    },
    {
      apiVersion: rbac,
      kind: "RoleBinding",
      metadata: publisher,
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: publisherName,
      },
      subjects: [publisherSubject],
    },
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: publisher,
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 2,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 120,
            backoffLimit: 0,
            template: {
              metadata: { labels: { app: publisherName } },
              spec: {
                automountServiceAccountToken: true,
                containers: [
                  {
                    env: [
                      {
                        name: "NODE_EXTRA_CA_CERTS",
                        value:
                          "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
                      },
                      { name: "CONSOLE_FLEET_PUBLISHER_ONLY", value: "true" },
                      {
                        name: "CONSOLE_FLEET_INVENTORY_PATH",
                        value:
                          "/var/run/console-fleet-inventory/inventory.json",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/console:latest",
                    name: "publisher",
                    resources: {
                      limits: { memory: "512Mi" },
                      requests: { cpu: "50m", memory: "128Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [
                      {
                        mountPath: "/var/run/console-fleet-inventory",
                        name: "fleet-inventory",
                        readOnly: true,
                      },
                    ],
                  },
                ],
                enableServiceLinks: false,
                restartPolicy: "Never",
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                serviceAccountName: publisherName,
                volumes: [
                  {
                    configMap: {
                      name: "console-fleet-inventory",
                      optional: true,
                    },
                    name: "fleet-inventory",
                  },
                ],
              },
            },
          },
        },
        schedule: "*/5 * * * *",
        startingDeadlineSeconds: 120,
        successfulJobsHistoryLimit: 1,
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "console",
          },
        },
      ],
      resources: [
        "rbac.yaml",
        "deployment.yaml",
        "service.yaml",
        "networkpolicy.yaml",
        "pdb.yaml",
        "externalsecret.yaml",
        "actions.yaml",
        "action-rbac.yaml",
        "action-admission.yaml",
        "fleet-publisher.yaml",
        "overview-evidence.yaml",
        "board.yaml",
      ],
    }),
  ],
  "networkpolicy.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-tailscale-to-console",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "tailscale",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "tailscale.com/parent-resource": "homelab-ingress",
                    "tailscale.com/parent-resource-type": "proxygroup",
                  },
                },
              },
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "tailscale",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "tailscale.com/parent-resource": "console",
                    "tailscale.com/parent-resource-ns": "agents",
                    "tailscale.com/parent-resource-type": "ingress",
                  },
                },
              },
            ],
            ports: [
              {
                port: 8788,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "console-kube-api",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 53,
                protocol: "UDP",
              },
              {
                port: 53,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "kube-system",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "k8s-app": "kube-dns",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchExpressions: [
            {
              key: "app",
              operator: "In",
              values: ["console", "console-fleet-snapshot-publisher"],
            },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-victoriametrics",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 8428,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "victoriametrics",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-loki",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 3100,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "loki",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-knowledge",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 3000,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-retrieval",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-chat-model",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "chat-model",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-email-classifier",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "email-agent",
                  },
                },
                podSelector: {
                  matchLabels: {
                    app: "email-classifier",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "console-to-executor",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 4400,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "executor",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "console",
          },
        },
        policyTypes: ["Egress"],
      },
    },
  ],
  "overview-evidence.yaml": overviewEvidenceManifests,
  "pdb.yaml": [disruptionBudget("console")],
  "rbac.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "console",
        namespace: "agents",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "console-reader",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["events", "namespaces", "nodes", "pods", "services"],
          verbs: ["list", "watch"],
        },
        {
          apiGroups: ["apps"],
          resources: ["deployments", "replicasets", "statefulsets"],
          verbs: ["list", "watch"],
        },
        {
          apiGroups: ["batch"],
          resources: ["cronjobs", "jobs"],
          verbs: ["list", "watch"],
        },
        {
          apiGroups: ["networking.k8s.io"],
          resources: ["ingresses"],
          verbs: ["list", "watch"],
        },
        {
          apiGroups: ["external-secrets.io"],
          resources: ["externalsecrets"],
          verbs: ["list", "watch"],
        },
        {
          apiGroups: ["external-secrets.io"],
          resources: ["clustersecretstores"],
          verbs: ["list"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: {
        name: "console-reader",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-reader",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "console-logs",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["pods/log"],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-logs",
        namespace: "agents",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-logs",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "console-logs",
        namespace: "sandbox",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "console-logs",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "console",
          namespace: "agents",
        },
      ],
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "console-http",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 8788,
            targetPort: "http",
          },
        ],
        selector: {
          app: "console",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/proxy-group": "homelab-ingress",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        name: "console",
        namespace: "agents",
      },
      spec: {
        defaultBackend: {
          service: {
            name: "console-http",
            port: {
              number: 8788,
            },
          },
        },
        ingressClassName: "tailscale",
        tls: [
          {
            hosts: ["console"],
          },
        ],
      },
    },
  ],
} satisfies ManifestBundle;

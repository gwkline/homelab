import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=ghcr.io/kubereboot/kured
export const KURED_IMAGE =
  "ghcr.io/kubereboot/kured:1.23.0@sha256:8dfd3c2e889337595731d801afc5c031b545876a29427897b3f711d2983f30c4";

const name = "kured";
const namespace = "kube-system";
const metadata = { name, namespace };
const digestStart = KURED_IMAGE.indexOf("@");
const tagStart = KURED_IMAGE.lastIndexOf(":", digestStart);
const rbacApi = "rbac.authorization.k8s.io";
const rbacVersion = `${rbacApi}/v1`;
const subjects = [{ kind: "ServiceAccount", ...metadata }];

export const manifests = {
  "kustomization.yaml": [
    kustomization({
      images: [
        {
          digest: KURED_IMAGE.slice(digestStart + 1),
          name: KURED_IMAGE.slice(0, tagStart),
          newTag: KURED_IMAGE.slice(tagStart + 1, digestStart),
        },
      ],
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      patches: [
        {
          patch: [
            "- op: add",
            "  path: /spec/template/spec/containers/0/args",
            "  value:",
            "    - --concurrency=1",
            "    - --reboot-delay=1m",
            "    - --drain-timeout=10m",
            "    - --annotate-nodes=true",
            "    - --time-zone=America/New_York",
            "    - --start-time=4:00",
            "    - --end-time=6:00",
            "    - --reboot-days=Sun",
          ].join("\n"),
          target: { kind: "DaemonSet", name },
        },
      ],
      resources: ["upstream.yaml"],
    }),
  ],
  "upstream.yaml": [
    {
      apiVersion: rbacVersion,
      kind: "ClusterRole",
      metadata: { name },
      rules: [
        { apiGroups: [""], resources: ["nodes"], verbs: ["get", "patch"] },
        {
          apiGroups: [""],
          resources: ["pods"],
          verbs: ["list", "delete", "get"],
        },
        { apiGroups: ["apps"], resources: ["daemonsets"], verbs: ["get"] },
        { apiGroups: [""], resources: ["pods/eviction"], verbs: ["create"] },
      ],
    },
    {
      apiVersion: rbacVersion,
      kind: "ClusterRoleBinding",
      metadata: { name },
      roleRef: { apiGroup: rbacApi, kind: "ClusterRole", name },
      subjects,
    },
    {
      apiVersion: rbacVersion,
      kind: "Role",
      metadata,
      rules: [
        {
          apiGroups: ["apps"],
          resourceNames: [name],
          resources: ["daemonsets"],
          verbs: ["update"],
        },
      ],
    },
    {
      apiVersion: rbacVersion,
      kind: "RoleBinding",
      metadata,
      roleRef: { apiGroup: rbacApi, kind: "Role", name },
      subjects,
    },
    { apiVersion: "v1", kind: "ServiceAccount", metadata },
    {
      apiVersion: "apps/v1",
      kind: "DaemonSet",
      metadata,
      spec: {
        selector: { matchLabels: { name } },
        template: {
          metadata: { labels: { name } },
          spec: {
            containers: [
              {
                command: [
                  "/usr/bin/kured",
                  "--reboot-sentinel=/sentinel/reboot-required",
                ],
                env: [
                  {
                    name: "KURED_NODE_ID",
                    valueFrom: { fieldRef: { fieldPath: "spec.nodeName" } },
                  },
                ],
                image: "ghcr.io/kubereboot/kured:1.23.0",
                imagePullPolicy: "IfNotPresent",
                name,
                ports: [{ containerPort: 8080, name: "metrics" }],
                securityContext: {
                  privileged: true,
                  readOnlyRootFilesystem: true,
                },
                volumeMounts: [
                  { mountPath: "/sentinel", name: "sentinel", readOnly: true },
                ],
              },
            ],
            hostPID: true,
            restartPolicy: "Always",
            serviceAccountName: name,
            tolerations: [
              {
                effect: "NoSchedule",
                key: "node-role.kubernetes.io/control-plane",
              },
              { effect: "NoSchedule", key: "node-role.kubernetes.io/master" },
            ],
            volumes: [
              {
                hostPath: { path: "/var/run", type: "Directory" },
                name: "sentinel",
              },
            ],
          },
        },
        updateStrategy: { type: "RollingUpdate" },
      },
    },
  ],
} satisfies ManifestBundle;

import { randomUUID } from "node:crypto";

import { isStorageAction } from "@homelab/api/action-policy";
import type { ConsoleAction } from "@homelab/api/actions";
import { allowsManualRun } from "@homelab/domain/cronjob";
import { allowsManualRefresh } from "@homelab/domain/external-secrets";
import { externalSecretsApi } from "@homelab/k8s/kinds/external-secrets";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import {
  actionFailure,
  batch,
  controllerPath,
  JobTemplate,
  patchObject,
  readObject,
  RecordJson,
  restartable,
} from "./action-kube-transport.ts";
import type { LiveObject, Transport } from "./action-kube-transport.ts";
import { rollback, setDeployerPaused } from "./deployer-action-kube.ts";
import { mutateStorage } from "./storage-action-kube.ts";

const trueFailure = Schema.Array(
  Schema.Struct({
    status: Schema.String,
    type: Schema.String,
  })
);
const PodTemplate = Schema.Struct({
  metadata: Schema.optionalKey(
    Schema.Struct({ labels: Schema.optionalKey(RecordJson) })
  ),
  spec: RecordJson,
});

const jobBody = Effect.fnUntraced(function* (
  action: Extract<ConsoleAction, { _tag: "RunSchedule" | "RetryJob" }>,
  source: LiveObject
) {
  const { spec } = source;
  if (spec === undefined) {
    return yield* actionFailure("not-eligible");
  }
  const fromSchedule = action._tag === "RunSchedule";
  if (fromSchedule && !allowsManualRun(spec.jobTemplate)) {
    return yield* actionFailure("not-eligible");
  }
  const template = yield* Schema.decodeUnknownEffect(JobTemplate)(
    fromSchedule ? spec.jobTemplate : { spec }
  ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
  if (!fromSchedule) {
    const conditions = yield* Schema.decodeUnknownEffect(trueFailure)(
      source.status?.conditions
    ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
    if (!conditions.some((c) => c.type === "Failed" && c.status === "True")) {
      return yield* actionFailure("not-eligible");
    }
  }
  if (template.spec.manualSelector === true) {
    return yield* actionFailure("not-eligible");
  }
  const pod = yield* Schema.decodeUnknownEffect(PodTemplate)(
    template.spec.template
  ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
  const selectorLabels = new Set([
    "controller-uid",
    "job-name",
    "batch.kubernetes.io/controller-uid",
    "batch.kubernetes.io/job-name",
  ]);
  const {
    selector: _selector,
    manualSelector: _manualSelector,
    ...copy
  } = template.spec;
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      ...template.metadata,
      name: `${action.target.name.slice(0, 40).replace(/[.-]+$/u, "")}-${randomUUID().slice(0, 12)}`,
      namespace: action.target.namespace,
    },
    spec: {
      ...copy,
      suspend: false,
      template: {
        metadata: {
          ...pod.metadata,
          labels: Object.fromEntries(
            Object.entries(pod.metadata?.labels ?? {}).filter(
              ([key]) => !selectorLabels.has(key)
            )
          ),
        },
        spec: { ...pod.spec, automountServiceAccountToken: false },
      },
    },
  };
});

export const mutate = Effect.fnUntraced(function* (
  send: Transport,
  action: ConsoleAction,
  now: string,
  id = randomUUID()
) {
  const { namespace, name, uid } = action.target;
  if (isStorageAction(action)) {
    return yield* mutateStorage(send, action, id);
  }
  if (action._tag === "PauseDeployer" || action._tag === "ResumeDeployer") {
    return yield* setDeployerPaused(send, action);
  }
  if (action._tag === "RollbackApp") {
    return yield* rollback(send, action, id);
  }
  if (action._tag === "ResyncExternalSecret") {
    const path = `${externalSecretsApi}/namespaces/${namespace}/externalsecrets/${name}`;
    const current = yield* readObject(send, path, action.target);
    if (
      !allowsManualRefresh(
        current.spec?.refreshPolicy,
        current.spec?.refreshInterval
      )
    ) {
      return yield* actionFailure("not-eligible");
    }
    yield* HttpClientRequest.patch(path).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        metadata: {
          annotations: { "force-sync": `${now}/${id}` },
          resourceVersion: current.metadata.resourceVersion,
        },
      }),
      HttpClientRequest.setHeader(
        "content-type",
        "application/merge-patch+json"
      ),
      send
    );
    return;
  }
  if (action._tag === "DeletePod") {
    yield* HttpClientRequest.delete(
      `/api/v1/namespaces/${namespace}/pods/${name}`
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        apiVersion: "v1",
        kind: "DeleteOptions",
        preconditions: { uid },
      }),
      send
    );
    return;
  }
  if (action._tag === "Scale" || action._tag === "Restart") {
    const path = controllerPath({ ...action.target, kind: action.kind });
    const current = yield* readObject(send, path, action.target);
    if (action._tag === "Scale") {
      return yield* patchObject(send, `${path}/scale`, current, {
        replicas: action.replicas,
      });
    }
    if (!restartable(current)) {
      return yield* actionFailure("not-eligible");
    }
    return yield* patchObject(send, path, current, {
      template: {
        metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": now } },
      },
    });
  }
  const jobs = batch(namespace, "jobs");
  const path = `${action._tag === "RetryJob" ? jobs : batch(namespace, "cronjobs")}/${name}`;
  const current = yield* readObject(send, path, action.target);
  if (action._tag === "ResumeSchedule" || action._tag === "SuspendSchedule") {
    return yield* patchObject(send, path, current, {
      suspend: action._tag === "SuspendSchedule",
    });
  }
  const body = yield* jobBody(action, current);
  yield* HttpClientRequest.post(jobs).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    send
  );
});

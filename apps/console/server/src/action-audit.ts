import { AuditEntry } from "@homelab/api/actions";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { actionFailure } from "./action-kube-transport.ts";
import type { kubeTransport } from "./action-kube-transport.ts";
import { isWakeOwner, wakeOwner } from "./wol-owner.ts";

type Transport = Effect.Success<typeof kubeTransport>;
const path = "/api/v1/namespaces/console-audit/configmaps";
const label = "homelab.gwkline.io/console-audit";
const List = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      data: Schema.Struct({ entry: Schema.fromJsonString(AuditEntry) }),
    })
  ),
  metadata: Schema.Struct({ continue: Schema.optionalKey(Schema.String) }),
});

export const appendActionAudit = (send: Transport, entry: AuditEntry) =>
  HttpClientRequest.post(path).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      apiVersion: "v1",
      data: { entry: JSON.stringify(entry) },
      immutable: true,
      kind: "ConfigMap",
      metadata: {
        labels: { [label]: "true" },
        name: `${entry.id}-${entry.phase}`,
      },
    }),
    send,
    Effect.asVoid,
    Effect.mapError(() => actionFailure("audit-unavailable"))
  );

export const listActionAudit = Effect.fnUntraced(function* (
  send: Transport,
  includeWake = true
) {
  const entries: AuditEntry[] = [];
  let cursor = "";
  do {
    const response = yield* HttpClientRequest.get(path).pipe(
      HttpClientRequest.setUrlParams({
        continue: cursor,
        labelSelector: `${label}=true`,
        limit: "200",
      }),
      send
    );
    const page = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(List)),
      Effect.mapError(() => actionFailure("audit-unavailable"))
    );
    entries.push(
      ...page.items
        .map((item) => item.data.entry)
        .filter((entry) => includeWake || entry.action !== "WakeMachine")
    );
    cursor = page.metadata.continue ?? "";
  } while (cursor !== "");
  return entries.toSorted((a, b) => b.at.localeCompare(a.at)).slice(0, 100);
});

export const listCallerActionAudit = Effect.fnUntraced(function* (
  send: Transport
) {
  const owner = yield* wakeOwner.pipe(Effect.orElseSucceed(() => ""));
  return yield* listActionAudit(send, yield* isWakeOwner(owner));
});

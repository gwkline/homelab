import { AuditEntry } from "@homelab/api/actions";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { assert } from "vitest";

import { actionFailure } from "../../server/src/action-kube-transport.ts";
import type { Transport } from "../../server/src/action-kube-transport.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const auditTransport =
  (audit: AuditEntry[]): Transport =>
  (request) =>
    Effect.gen(function* () {
      assert.equal(request.url, "/api/v1/namespaces/console-audit/configmaps");
      if (request.method === "GET") {
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            items: audit.map((entry) => ({
              data: { entry: encodeJson(entry) },
            })),
            metadata: {},
          })
        );
      }
      if (request.body._tag !== "Uint8Array") {
        return yield* actionFailure("audit-unavailable");
      }
      const body = yield* Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            data: Schema.Struct({ entry: Schema.fromJsonString(AuditEntry) }),
          })
        )
      )(new TextDecoder().decode(request.body.body));
      audit.push(body.data.entry);
      return HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: 201 })
      );
    }).pipe(Effect.mapError(() => actionFailure("audit-unavailable")));

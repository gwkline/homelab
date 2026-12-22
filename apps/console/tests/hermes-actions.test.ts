import { assert, it } from "@effect/vitest";
import { ActionActor, AuditEntry } from "@homelab/api/actions";
import { ConfigProvider, Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import type { Transport } from "../server/src/action-kube-transport.ts";
import { hermesActions } from "../server/src/hermes-actions.ts";
import { hermesRuns } from "../server/src/hermes-runs.ts";

const id = "run_0123456789abcdef0123456789abcdef";
const continuationId = "20261222_100700_abcdef";
const prompt = "Inspect backup freshness";
const upstream = (
  requests: Request[],
  { rotated = false, timestampMissing = false } = {}
) =>
  HttpClient.make((request, url) =>
    Effect.sync(() => {
      const body =
        request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : null;
      const captured = new Request(url, {
        body,
        headers: request.headers,
        method: request.method,
      });
      requests.push(captured);
      let reply: unknown = {};
      if (url.pathname === "/api/sessions") {
        reply = {
          data: [
            {
              ...(rotated ? { _lineage_root_id: id } : {}),
              id: rotated ? continuationId : id,
              ...(timestampMissing ? { ended_at: 132 } : {}),
              source: "api_server",
              started_at: 125,
              title: "Backup freshness",
            },
          ],
        };
      } else if (url.pathname.endsWith("/messages")) {
        const firstPrompt =
          url.searchParams.get("include_compacted") === "true"
            ? prompt
            : "Later follow-up";
        reply = {
          data: [
            { content: firstPrompt, role: "user" },
            { content: "Private tool result", role: "tool" },
            { content: "Backup is current", role: "assistant" },
          ],
        };
      } else if (url.pathname === `/v1/runs/${id}`) {
        reply = {
          created_at: 125,
          status: "completed",
          ...(timestampMissing ? {} : { updated_at: 130 }),
        };
      } else if (url.pathname === "/v1/runs") {
        reply = { run_id: id };
      }
      return HttpClientResponse.fromWeb(
        request,
        Response.json(reply, { status: request.method === "POST" ? 202 : 200 })
      );
    })
  );

const withClient = (
  requests: Request[],
  options?: Parameters<typeof upstream>[1]
) =>
  hermesRuns.pipe(
    Effect.provideService(HttpClient.HttpClient, upstream(requests, options)),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord({
        CONSOLE_HERMES_API_KEY: "test-only-hermes-key",
        CONSOLE_HERMES_URL: "http://hermes.example.test",
      })
    )
  );

const decodeEnvelope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ data: Schema.Struct({ entry: Schema.String }) })
  )
);
const decodeAudit = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AuditEntry)
);
const auditTransport =
  (audit: AuditEntry[], raw: string[]): Transport =>
  (request) =>
    Effect.gen(function* () {
      if (request.body._tag === "Uint8Array") {
        const body = yield* decodeEnvelope(
          new TextDecoder().decode(request.body.body)
        );
        raw.push(body.data.entry);
        audit.push(yield* decodeAudit(body.data.entry));
      }
      return HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: 201 })
      );
    }).pipe(Effect.orDie);

it.effect("projects recent sessions and the observed run outcome", () =>
  Effect.gen(function* () {
    const requests: Request[] = [];
    const hermes = yield* withClient(requests);
    const actions = hermesActions(
      new Set(["operator"]),
      auditTransport([], []),
      hermes
    );
    const rows = yield* actions
      .ListHermesRuns()
      .pipe(Effect.provideService(ActionActor, "operator"));
    assert.deepEqual(rows, [
      {
        endedAt: "1970-01-01T00:02:10.000Z",
        id,
        prompt,
        source: "api_server",
        startedAt: "1970-01-01T00:02:05.000Z",
        status: "completed",
        summary: "Backup is current",
        task: "Backup freshness",
      },
    ]);
    assert.isTrue(
      requests.every(
        (req) =>
          req.headers.get("authorization") === "Bearer test-only-hermes-key"
      )
    );
  })
);

it.effect("uses the original run for a compressed continuation's status", () =>
  Effect.gen(function* () {
    const requests: Request[] = [];
    const hermes = yield* withClient(requests, { rotated: true });
    const [row] = yield* hermes.list();
    assert.equal(row?.id, continuationId);
    assert.equal(row?.status, "completed");
    assert.isTrue(
      requests.some(({ url }) => new URL(url).pathname === `/v1/runs/${id}`)
    );
  })
);

it.effect("falls back to the session end time for a terminal run", () =>
  Effect.gen(function* () {
    const hermes = yield* withClient([], { timestampMissing: true });
    const [row] = yield* hermes.list();
    assert.equal(row?.endedAt, "1970-01-01T00:02:12.000Z");
  })
);

it.effect(
  "requires an operator and confirmation, verifies a re-run, and audits without prompt text",
  () =>
    Effect.gen(function* () {
      const requests: Request[] = [];
      const audit: AuditEntry[] = [];
      const raw: string[] = [];
      const actions = hermesActions(
        new Set(["operator"]),
        auditTransport(audit, raw),
        yield* withClient(requests)
      );
      const task = { _tag: "Rerun", id, prompt } as const;
      const run = (actor: string, confirmation: boolean, expected = prompt) =>
        actions
          .StartHermesTask({
            confirmation,
            task: { ...task, prompt: expected },
          })
          .pipe(Effect.provideService(ActionActor, actor));
      const denied = yield* Effect.flip(run("reader", true));
      const unconfirmed = yield* Effect.flip(run("operator", false));
      assert.equal(denied.code, "forbidden");
      assert.equal(unconfirmed.code, "confirmation-required");
      assert.isEmpty(requests);
      assert.isEmpty(audit);
      const changed = yield* Effect.flip(
        run("operator", true, "Edited prompt")
      );
      assert.equal(changed.code, "conflict");
      assert.isEmpty(audit);
      assert.equal(yield* run("operator", true), id);
      const post = requests.find((req) => req.method === "POST");
      assert.equal(post?.headers.get("idempotency-key"), audit[0]?.id);
      if (!post) {
        return assert.fail("Expected a Hermes POST");
      }
      const payload = yield* Effect.promise(() => post.json());
      assert.deepEqual(payload, { input: prompt });
      assert.deepEqual(
        audit.map(({ action, phase }) => [action, phase]),
        [
          ["RerunHermesTask", "requested"],
          ["RerunHermesTask", "succeeded"],
        ]
      );
      assert.isTrue(raw.every((entry) => !entry.includes(prompt)));
    })
);

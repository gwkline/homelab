// The live layer against a real in-process API server: real HTTP, real
// sockets, real reconnects. Every behaviour the panel depends on — the
// SYNC event that replaces state, permission failures surfacing with
// their status, undecodable objects skipped, the 410 path, and the token
// re-read on every connection — is pinned here against the wire.
import { writeFileSync } from "node:fs";

import { it } from "@effect/vitest";
import type { NodeEvent } from "@homelab/k8s/errors";
import { clusterSecretStoreSpec } from "@homelab/k8s/kinds/external-secrets";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { Fiber, Queue, Stream, Effect } from "effect";
import { assert } from "vitest";

import { confirmed } from "./confirmed.ts";
import {
  foldMachines,
  FORBIDDEN_BODY,
  GONE_LINE,
  isolatedTokenFile,
  listBody,
  MALFORMED_LINE,
  nameEvent,
  session,
  startFakeApi,
  takeSync,
  TOKEN_FILE,
  watchLine,
} from "./fake-api.ts";

it.live(
  "a reconnect's SYNC replaces state, so deletions in the gap cannot survive",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeApi();
      writeFileSync(TOKEN_FILE, "token-one");
      api.lists.push({
        status: 200,
        body: listBody(["server", "agent-1"], "1"),
      });
      api.watches.push([
        watchLine("ADDED", "server"),
        watchLine("ADDED", "agent-1"),
      ]);
      // During the gap the second node is deleted: the second list serves
      // only the survivor, and no delete event ever arrives.
      api.lists.push({ status: 200, body: listBody(["server"], "2") });
      api.watches.push([watchLine("ADDED", "server")]);

      const kubernetes = yield* Effect.provide(
        Kubernetes,
        session(api, TOKEN_FILE)
      );
      const events = yield* Stream.runCollect(
        Stream.take(
          Stream.filter(
            confirmed(kubernetes.watchNodes()),
            (event) => event.type === "SYNC"
          ),
          2
        )
      );
      const folded = foldMachines([...events].map(nameEvent));
      assert.isTrue(folded.has("server"), "the survivor is present");
      assert.isFalse(
        folded.has("agent-1"),
        "the node deleted in the gap is gone"
      );
      yield* api.close;
    })
);

it.live("a refused list surfaces with its status instead of retrying", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({ status: 403, body: FORBIDDEN_BODY });

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const exit = yield* Effect.exit(
      Stream.runHead(
        Stream.take(
          Stream.filter(
            kubernetes.watchKind(clusterSecretStoreSpec),
            (event) => event.type === "SYNC"
          ),
          5
        )
      )
    );
    assert.isTrue(exit._tag === "Failure");
    const failure = exit._tag === "Failure" ? String(exit.cause) : "";
    assert.include(failure, "403");
    yield* api.close;
  })
);

it.live("an immediately expired watch emits no SYNC for its list", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({ status: 200, body: listBody(["stale"], "1") });
    api.watches.push([GONE_LINE]);
    // Connections two and three are the re-list and its watch.
    api.lists.push(
      { status: 200, body: listBody(["stale"], "1") },
      { status: 200, body: listBody(["server"], "2") }
    );
    api.watches.push([GONE_LINE], []);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const [first] = yield* Stream.runCollect(
      Stream.take(confirmed(kubernetes.watchNodes()), 1)
    );
    assert.deepEqual(
      first?.type === "SYNC" ? first.values.map((node) => node.name) : [],
      ["server"]
    );
    yield* api.close;
  })
);

it.live("a refused watch is denied, then recovers once granted", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({ status: 200, body: listBody(["server"], "1") });
    api.watchRefusals.push(403);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const seen: string[] = [];
    const watch = yield* Effect.forkChild(
      Stream.runForEach(
        Stream.take(
          confirmed(
            kubernetes.watchNodes({
              onStatus: (status) =>
                Effect.sync(() => {
                  seen.push(status._tag);
                }),
            })
          ),
          1
        ),
        (event) =>
          Effect.sync(() => {
            seen.push(event.type);
          })
      )
    );
    yield* Effect.sleep("200 millis");
    assert.deepEqual(seen, ["permanent"]);
    api.watchRefusals.pop();
    yield* Fiber.join(watch);
    assert.deepEqual(seen, ["permanent", "live", "SYNC"]);
    yield* api.close;
  })
);

it.live("an undecodable object is skipped and the watch carries on", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({ status: 200, body: listBody(["server"], "1") });
    api.watches.push([
      watchLine("ADDED", "server"),
      // A malformed object: not a node. The watch must skip it and still
      // deliver the following event.
      MALFORMED_LINE,
      watchLine("MODIFIED", "server"),
    ]);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const events = yield* Stream.runCollect(
      Stream.take(
        Stream.filter(
          confirmed(kubernetes.watchNodes()),
          (event) => event.type !== "SYNC"
        ),
        2
      )
    );
    assert.deepEqual(
      [...events].map((event) => event.type),
      ["ADDED", "MODIFIED"]
    );
    yield* api.close;
  })
);

it.live("an ERROR envelope reconnects with a fresh snapshot", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({ status: 200, body: listBody(["server"], "1") });
    api.watches.push([GONE_LINE]);
    api.lists.push({ status: 200, body: listBody(["server"], "2") });
    api.watches.push([watchLine("ADDED", "server")]);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const events = yield* Stream.runCollect(
      Stream.take(
        Stream.filter(
          confirmed(kubernetes.watchNodes()),
          (event) => event.type === "SYNC"
        ),
        2
      )
    );
    assert.deepEqual([...events].length, 2);
    yield* api.close;
  })
);

it.live("the service-account token is re-read on every connection", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    const tokenFile = yield* isolatedTokenFile();
    writeFileSync(tokenFile, "token-one");
    api.lists.push({ status: 200, body: listBody(["server"], "1") });
    api.watches.push([watchLine("ADDED", "server")]);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, tokenFile)
    );
    const queue = yield* Effect.acquireRelease(
      Queue.unbounded<NodeEvent>(),
      (q) => Queue.shutdown(q)
    );
    const drain = yield* Effect.forkScoped(
      Stream.runForEach(
        Stream.filter(
          confirmed(kubernetes.watchNodes()),
          (event) => event.type === "SYNC"
        ),
        (event) => Queue.offer(queue, event)
      )
    );

    // First connection: the original token.
    yield* takeSync(queue, "first sync never arrived");

    // The projected token file rotates; the next connection must carry
    // the new value without a restart.
    writeFileSync(tokenFile, "token-two");
    api.lists.push({ status: 200, body: listBody(["server"], "2") });
    api.watches.push([watchLine("ADDED", "server")]);
    yield* takeSync(queue, "second sync never arrived");

    yield* Fiber.interrupt(drain);
    // The reconnect re-read the rotated file.
    assert.include(api.tokens[0] ?? "", "token-one");
    assert.include(api.tokens.at(-1) ?? "", "token-two");
    yield* api.close;
  })
);

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { syntheticRequest } from "../src/cases.ts";
import { makeOpenAiLoopbackAdapter } from "../src/openai-loopback.ts";
import { resolveLoopback } from "../src/policy.ts";
import { fixtureIdentity, httpFixture } from "./http-fixture.ts";

it.live(
  "refuses disallowed endpoints and redirects without forwarding credentials",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* httpFixture;
        const request = syntheticRequest("synthetic: say cobalt");
        for (const baseUrl of [
          "https://192.0.2.9",
          "http://169.254.169.254",
          "http://0.0.0.0",
          "http://[::ffff:192.0.2.9]",
          `http://user:synthetic-secret@127.0.0.1:${fixture.port}`,
          `${fixture.origin}/?token=synthetic-secret`,
          "file:///etc/hosts",
        ]) {
          const adapter = makeOpenAiLoopbackAdapter({
            baseUrl,
            identity: fixtureIdentity,
          });
          const error = yield* Effect.flip(adapter.generate(request));
          assert.equal(error.kind, "policy-denied");
          assert.notInclude(error.message, "synthetic-secret");
        }
        assert.lengthOf(fixture.posted, 0);

        const adapter = makeOpenAiLoopbackAdapter({
          baseUrl: fixture.origin,
          identity: fixtureIdentity,
        });
        const redirected = yield* Effect.flip(
          adapter.generate(syntheticRequest("synthetic: redirect"))
        );
        assert.equal(redirected.kind, "policy-denied");
        assert.equal(redirected.status, 307);
        const result = yield* adapter.generate({
          ...syntheticRequest("synthetic: json"),
          responseFormat: "json",
          maxTokens: 3,
        });
        assert.deepEqual(result.usage, { inputTokens: 4, outputTokens: 2 });
        assert.equal(result.text, '{"color":"cobalt"}');
        assert.lengthOf(fixture.posted, 2);
        assert.include(
          fixture.posted[1]?.body,
          '"response_format":{"type":"json_object"}'
        );
        assert.include(fixture.posted[1]?.body, '"max_tokens":3');
        for (const { headers, body } of fixture.posted) {
          assert.isUndefined(headers.authorization);
          assert.isUndefined(headers["proxy-authorization"]);
          assert.isUndefined(headers.cookie);
          assert.notInclude(body, "synthetic-secret");
        }
        const plainText = yield* Effect.flip(
          adapter.generate({ ...request, responseFormat: "json" })
        );
        assert.equal(plainText.kind, "malformed-response");
        assert.notInclude(plainText.message, "cobalt-asteroid");
      })
    )
);

it.live(
  "pins the checked IP while preserving Host and rejects mixed or changed DNS answers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* httpFixture;
        let lookups = 0;
        const host = "model-fixture.invalid";
        const baseUrl = `http://${host}:${fixture.port}`;
        const adapter = makeOpenAiLoopbackAdapter({
          baseUrl,
          identity: fixtureIdentity,
          resolveAddresses: (name) => {
            assert.equal(name, host);
            lookups += 1;
            return Promise.resolve(
              lookups === 1
                ? [{ address: "127.0.0.1" }]
                : [{ address: "127.0.0.1" }, { address: "192.0.2.2" }]
            );
          },
        });
        const request = syntheticRequest("synthetic: say cobalt");
        const result = yield* adapter.generate(request);
        assert.equal(result.text, "cobalt-asteroid");
        assert.equal(
          (yield* Effect.flip(adapter.generate(request))).kind,
          "policy-denied"
        );
        assert.equal(lookups, 2);
        assert.lengthOf(fixture.posted, 1);
        assert.equal(
          fixture.posted[0]?.headers.host,
          `${host}:${fixture.port}`
        );
        const noAnswers = yield* Effect.flip(
          resolveLoopback(baseUrl, () => Promise.resolve([]))
        );
        assert.equal(noAnswers.kind, "policy-denied");
        const lookupFailure = yield* Effect.flip(
          resolveLoopback(baseUrl, () =>
            Promise.reject(new Error("private DNS error"))
          )
        );
        assert.equal(lookupFailure.kind, "policy-denied");
        assert.notInclude(lookupFailure.message, "private DNS error");
      })
    )
);

it.live(
  "falls back after a loopback connect failure without retrying HTTP errors",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* httpFixture;
        const host = `model-fixture.invalid:${fixture.port}`;
        const adapter = makeOpenAiLoopbackAdapter({
          baseUrl: `http://${host}`,
          identity: fixtureIdentity,
          resolveAddresses: () =>
            Promise.resolve([
              { address: "::1" },
              { address: "127.0.0.1" },
              { address: "127.0.0.1" },
            ]),
        });
        const result = yield* adapter.generate(
          syntheticRequest("synthetic: say cobalt")
        );
        assert.equal(result.text, "cobalt-asteroid");
        const unavailable = yield* Effect.flip(
          adapter.generate(syntheticRequest("synthetic: http-error"))
        );
        assert.equal(unavailable.status, 503);
        assert.lengthOf(fixture.posted, 2);
        assert.isTrue(
          fixture.posted.every(({ headers }) => headers.host === host)
        );
      })
    )
);

it.live("recognizes only IPv6 loopback and mapped 127/8 addresses", () =>
  Effect.gen(function* () {
    for (const ip of [
      "::1",
      "::ffff:127.20.3.4",
      "::ffff:7f01:1",
      "127.1.2.3",
    ]) {
      const destination = yield* resolveLoopback(
        "http://model-fixture.invalid",
        () => Promise.resolve([{ address: ip }])
      );
      assert.deepEqual(destination.addresses, [ip]);
    }
    for (const ip of [
      "::",
      "::ffff:0.0.0.0",
      "::ffff:192.0.2.1",
      "10.0.0.1",
      "fe80::1",
      "not-an-ip",
    ]) {
      const failure = yield* Effect.flip(
        resolveLoopback("http://model-fixture.invalid", () =>
          Promise.resolve([{ address: ip }])
        )
      );
      assert.equal(failure.kind, "policy-denied");
    }
  })
);

it.live(
  "rejects unsupported and invalid requests before resolution and decodes only valid results",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* httpFixture;
        let lookups = 0;
        const adapter = makeOpenAiLoopbackAdapter({
          baseUrl: `http://model-fixture.invalid:${fixture.port}`,
          identity: fixtureIdentity,
          resolveAddresses: () => {
            lookups += 1;
            return Promise.resolve([{ address: "127.0.0.1" }]);
          },
        });
        const request = syntheticRequest("synthetic: say cobalt");
        const tool = { name: "synthetic-tool", parameters: {} };
        assert.equal(
          (yield* Effect.flip(adapter.generate({ ...request, tools: [tool] })))
            .kind,
          "unsupported-operation"
        );
        assert.equal(
          (yield* Effect.flip(adapter.generate({ messages: [] }))).kind,
          "invalid-request"
        );
        assert.equal(lookups, 0);
        assert.lengthOf(fixture.posted, 0);
        const missing = yield* Effect.flip(
          adapter.generate(syntheticRequest("synthetic: missing-content"))
        );
        assert.equal(missing.kind, "malformed-response");
        const unavailable = yield* Effect.flip(
          adapter.generate(syntheticRequest("synthetic: http-error"))
        );
        assert.equal(unavailable.kind, "http");
        assert.equal(unavailable.status, 503);
        assert.notInclude(unavailable.message, "synthetic-private-error-body");
      })
    )
);

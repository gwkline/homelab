import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import {
  deleteContainerVersion,
  getOwnerKind,
  listContainerPackages,
  listContainerVersions,
} from "../../packages.ts";
import { GitHubFake } from "../fake.ts";
import { startFakeGitHub } from "./fake-server.ts";
import { firstError } from "./helpers.ts";
import { session } from "./session.ts";

const version = (id: number, packageType = "container") => ({
  created_at: "2026-12-09T00:00:00Z",
  html_url: null,
  id,
  metadata: {
    container: { tags: ["latest", "sha-abc"] },
    package_type: packageType,
  },
  name: "sha256:abcdef",
  updated_at: "2026-12-09T00:01:00Z",
  url: `https://api.github.com/versions/${id}`,
});

const bodyOf = (value: unknown): string => JSON.stringify(value);

const containerPackage = {
  created_at: "2026-12-09T00:00:00Z",
  html_url:
    "https://github.com/orgs/o/packages/container/homelab%2Ffactory%2Fworker",
  id: 3,
  name: "homelab/factory/worker",
  package_type: "container",
  updated_at: "2026-12-09T00:01:00Z",
  url: "https://api.github.com/orgs/o/packages/container/homelab%2Ffactory%2Fworker",
  visibility: "private",
};

it.live("the owner endpoint tells an organization from a user", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      { body: '{"type":"Organization"}', status: 200 },
      { body: '{"type":"User"}', status: 200 }
    );
    const layer = session(api.port);
    const organization = yield* getOwnerKind({ owner: "gwkline" }).pipe(
      Effect.provide(layer)
    );
    const user = yield* getOwnerKind({ owner: "gwkline" }).pipe(
      Effect.provide(layer)
    );
    assert.deepEqual(organization, "organization");
    assert.deepEqual(user, "user");
    assert.deepEqual(api.requests[0]?.url, "/users/gwkline");
    yield* api.close;
  })
);

it.live("an owner type outside the package API fails to decode", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: '{"type":"Bot"}', status: 200 });
    const error = yield* firstError(
      getOwnerKind({ owner: "gwkline" }).pipe(Effect.provide(session(api.port)))
    );
    assert.deepEqual(error.kind, "decode");
    yield* api.close;
  })
);

it.live("org container versions keep the package path encoded", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: bodyOf([version(7)]), status: 200 });
    const result = yield* listContainerVersions({
      owner: "gwkline",
      ownerKind: "organization",
      packageName: "homelab/factory/worker",
    }).pipe(Effect.provide(session(api.port)));
    assert.deepEqual(result.items[0]?.name, "sha256:abcdef");
    assert.deepEqual(result.items[0]?.metadata.container.tags, [
      "latest",
      "sha-abc",
    ]);
    const [request] = api.requests;
    assert.ok(request);
    assert.include(
      request.url,
      "/orgs/gwkline/packages/container/homelab%2Ffactory%2Fworker/versions"
    );
    yield* api.close;
  })
);

it.live("a user-owned package uses the users path", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: bodyOf([version(7)]), status: 200 });
    yield* listContainerVersions({
      owner: "gwkline",
      ownerKind: "user",
      packageName: "homelab/panel",
    }).pipe(Effect.provide(session(api.port)));
    assert.include(
      api.requests[0]?.url ?? "",
      "/users/gwkline/packages/container/homelab%2Fpanel/versions"
    );
    yield* api.close;
  })
);

it.live("container packages decode with their visibility", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: bodyOf([containerPackage]), status: 200 });
    const result = yield* listContainerPackages({
      owner: "gwkline",
      ownerKind: "organization",
      visibility: "private",
    }).pipe(Effect.provide(session(api.port)));
    assert.deepEqual(result.items[0]?.visibility, "private");
    const url = new URL(api.requests[0]?.url ?? "", "http://fake");
    assert.deepEqual(url.searchParams.get("package_type"), "container");
    assert.deepEqual(url.searchParams.get("visibility"), "private");
    yield* api.close;
  })
);

it.live("a non-container package version is a decode failure", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({
      body: bodyOf([version(7, "npm")]),
      status: 200,
    });
    const error = yield* firstError(
      listContainerVersions({
        owner: "gwkline",
        ownerKind: "organization",
        packageName: "homelab/panel",
      }).pipe(Effect.provide(session(api.port)))
    );
    assert.deepEqual(error.kind, "decode");
    yield* api.close;
  })
);

it.live("deleting a version sends DELETE and accepts no body", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ status: 204 });
    const result = yield* deleteContainerVersion({
      owner: "gwkline",
      ownerKind: "organization",
      packageName: "homelab/panel",
      versionId: 7,
    }).pipe(Effect.provide(session(api.port)));
    assert.deepEqual(result.status, 204);
    const [request] = api.requests;
    assert.ok(request);
    assert.deepEqual(request.method, "DELETE");
    assert.include(
      request.url,
      "/orgs/gwkline/packages/container/homelab%2Fpanel/versions/7"
    );
    yield* api.close;
  })
);

it.live("a package name that could escape the path is refused", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    const error = yield* firstError(
      listContainerVersions({
        owner: "gwkline",
        ownerKind: "organization",
        packageName: "../secrets",
      }).pipe(Effect.provide(session(api.port)))
    );
    assert.deepEqual(error.kind, "config");
    assert.deepEqual(api.requests.length, 0);
    yield* api.close;
  })
);

it.live("the client's fake layer answers the package shapes", () =>
  Effect.gen(function* () {
    const result = yield* listContainerVersions({
      owner: "gwkline",
      ownerKind: "organization",
      packageName: "homelab/panel",
    }).pipe(
      Effect.provide(
        GitHubFake(() => Effect.succeed({ body: [version(8)], status: 200 }))
      )
    );
    assert.deepEqual(result.items[0]?.id, 8);
  })
);

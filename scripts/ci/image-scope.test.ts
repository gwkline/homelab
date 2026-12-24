import assert from "node:assert/strict";
import { test } from "node:test";

import { selectImages } from "./image-scope.ts";

const images = [
  {
    dir: "apps/a",
    dockerfile: `FROM node
COPY package.json package-lock.json ./
COPY --chown=0:0 apps/a/package.json \\
  apps/a/main.ts /app/
COPY packages/process/src/ /app/process/
COPY --from=build /out /bin/`,
  },
  {
    dir: "apps/b",
    dockerfile: `FROM node
COPY package.json package-lock.json ./
COPY apps/b/ /app/`,
  },
  { dir: "images/c", dockerfile: "FROM scratch" },
];

const dirs = (paths: string[] | null, before?: unknown, after?: unknown) =>
  selectImages(
    images,
    paths,
    (ref: string) => JSON.stringify(ref === "base" ? before : after) ?? ""
  ).map(({ dir }) => dir);

test("image scope follows context inputs rather than Dockerfile directories", () => {
  assert.deepEqual(dirs(["apps/a/tsconfig.json", "apps/b/main.test.ts"]), []);
  assert.deepEqual(dirs(["apps/a/main.ts"]), ["apps/a"]);
  assert.deepEqual(dirs(["packages/process/src/live.ts"]), ["apps/a"]);
  assert.deepEqual(dirs(["apps/b/new-module.ts"]), ["apps/b"]);
  assert.deepEqual(dirs(["images/c/Dockerfile"]), ["images/c"]);
  assert.deepEqual(dirs(["apps/b/Dockerfile.dockerignore"]), ["apps/b"]);
  assert.deepEqual(
    dirs([".dockerignore"]),
    images.map(({ dir }) => dir)
  );
  assert.deepEqual(
    dirs(null),
    images.map(({ dir }) => dir)
  );
});

test("CI-only root scripts do not invalidate dependency installs", () => {
  const before = { dependencies: { foo: "1.0.0" }, scripts: { test: "old" } };
  const after = {
    ...before,
    scripts: { test: "new", "test:ci": "node --test" },
  };
  assert.deepEqual(dirs(["package.json"], before, after), []);
  assert.deepEqual(
    dirs(["package.json"], before, {
      ...after,
      dependencies: { foo: "2.0.0" },
    }),
    ["apps/a", "apps/b"]
  );
  assert.deepEqual(dirs(["package.json"], undefined, after), [
    "apps/a",
    "apps/b",
  ]);
});

test("scope v3 workspace-only lock changes to copied manifests, not shared resolutions", () => {
  const before = {
    lockfileVersion: 3,
    packages: {
      "": {},
      "apps/a": { dependencies: { foo: "1.0.0" } },
      "node_modules/a": { link: true, resolved: "apps/a" },
      "node_modules/foo": { version: "1.0.0" },
    },
  };
  const after = {
    ...before,
    packages: { ...before.packages, "apps/a": { dependencies: {} } },
  };
  assert.deepEqual(dirs(["package-lock.json"], before, after), ["apps/a"]);
  assert.deepEqual(
    dirs(["package-lock.json"], before, {
      ...after,
      packages: { ...after.packages, "node_modules/foo": { version: "2.0.0" } },
    }),
    ["apps/a", "apps/b"]
  );
});

test("unrecognized context sources stay conservative", () => {
  const wildcard = {
    dir: "apps/wildcard",
    dockerfile: "COPY packages/* /app/",
  };
  const bind = {
    dir: "apps/bind",
    dockerfile: "RUN --mount=type=bind,source=data,target=/data cat /data",
  };
  assert.deepEqual(
    selectImages([wildcard, bind], ["data"], () => ""),
    [wildcard, bind]
  );
});

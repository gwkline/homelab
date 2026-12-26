import { expect, it } from "vitest";

import { photosTailnet } from "../server/src/photos-capacity.ts";
import {
  immichHref,
  photosService,
} from "../web/src/overview/photos-service.ts";

const services = ["immich-server", "immich-db", "immich-cache"].map((name) => ({
  desiredReplicas: 1,
  generation: 2,
  name,
  namespace: "photos",
  observedGeneration: 2,
  readyReplicas: 1,
}));

it("requires all three current service observations", () => {
  expect(photosService(services).label).toBe("Photos services ready");
  for (const incomplete of [
    null,
    [],
    services.slice(1),
    services.map((app) => ({ ...app, namespace: "sandbox" })),
    services.map((app) => ({ ...app, observedGeneration: 1 })),
    services.map(
      ({
        name,
        namespace,
        generation,
        observedGeneration,
        desiredReplicas,
      }) => ({
        name,
        namespace,
        generation,
        observedGeneration,
        desiredReplicas,
      })
    ),
  ]) {
    expect(photosService(incomplete).label).toBe("Service status unknown");
  }
});

it("distinguishes a paused pilot from one unavailable dependency", () => {
  const paused = services.map((app) => ({
    ...app,
    desiredReplicas: 0,
    readyReplicas: 0,
  }));
  expect(photosService(paused)).toEqual({
    label: "Photos is paused",
    urgent: false,
  });
  for (const dependency of services) {
    const outage = services.map((app) =>
      app === dependency ? { ...app, readyReplicas: 0 } : app
    );
    expect(photosService(outage).urgent).toBe(true);
  }
});

it("links only to the reserved Photos name on an enabled Console tailnet", () => {
  const suffix = ["fixture", "ts", "net"].join(".");
  const host = `console.${suffix}`;
  expect(photosTailnet(false, host)).toBeNull();
  expect(immichHref(photosTailnet(true, `${host}:443`))).toBe(
    `https://photos.${suffix}/`
  );
  expect(immichHref(photosTailnet(true, host, suffix))).toBe(
    `https://photos.${suffix}/`
  );
  expect(
    photosTailnet(true, host, ["other", "ts", "net"].join("."))
  ).toBeNull();
  expect(photosTailnet(true, host, "invalid.internal")).toBeNull();
  for (const invalid of [
    undefined,
    `${host}.example.org`,
    `${host}:80`,
    "example.org",
    `photos.${suffix}`,
    `console.x.${suffix}`,
    `${host}@evil.invalid`,
  ]) {
    expect(photosTailnet(true, invalid)).toBeNull();
  }
  for (const invalid of [
    null,
    "",
    "../",
    "example.org",
    "x@host",
    "a/",
    "-bad",
    "a".repeat(64),
  ]) {
    expect(immichHref(invalid)).toBeNull();
  }
});

it("surfaces a confirmed shortfall even when another service is missing", () => {
  expect(
    photosService(
      services.slice(1, 2).map((app) => ({ ...app, desiredReplicas: 2 }))
    )
  ).toEqual({
    app: "immich-db",
    label: "Photo database is below capacity",
    urgent: true,
  });
});

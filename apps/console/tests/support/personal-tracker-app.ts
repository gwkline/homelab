import { Effect, Schema } from "effect";
import { expect } from "vitest";

import { personalTrackerRoutes } from "../../server/src/personal/tracker-route.ts";
import { personalApp, read, sentinel } from "./personal-app.ts";

export const tracker = "/api/personal/tracker";
export const items = `${tracker}/items`;
export const decisions = `${tracker}/decisions`;
export const open = (settings?: Readonly<Record<string, string>>) =>
  personalApp(personalTrackerRoutes(), settings);
export const asOf = "2028-03-12T04:30:00Z";
export const evidenceRef = {
  id: "synthetic-receipt",
  label: "Synthetic evidence",
  recordedAt: asOf,
};
export const common = { evidenceRefs: [evidenceRef], title: sentinel };
export const at = (instant = asOf, timeZone = "UTC") =>
  `${decisions}?${new URLSearchParams({ asOf: instant, timeZone })}`;

type Request = Effect.Success<ReturnType<typeof open>>["request"];
export const readAfterRequest = (route: string, request: Request) =>
  request(route).pipe(
    Effect.flatMap((response) => {
      expect(response.status).toBe(200);
      return read(response, Schema.Unknown);
    })
  );

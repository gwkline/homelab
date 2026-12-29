import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import {
  CreatePersonalItemRequest,
  UpdatePersonalItemRequest,
} from "@homelab/api/personal";
import { Effect } from "effect";
import { Headers } from "effect/http";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { isPersonalOwner } from "../server/src/auth/caller.ts";
import {
  admitPersonalSourceScope,
  decodePersonalItemRequest,
  guardPersonalSourceBoundary,
} from "../server/src/personal/source-boundary.ts";

const sentinel = "SENTINEL_SECRET_PAYLOAD_987";
const jsonBody = (value: unknown) =>
  Effect.promise(() => Response.json(value).text());

const callbacks = () => ({
  adapter: vi.fn(),
  fetch: vi.fn(),
  index: vi.fn(),
  log: vi.fn(),
  store: vi.fn(() => "synthetic result"),
});

describe("personal source admission", () => {
  it.effect.each([
    ["missing_scope", [undefined, null, "", "  ", { title: sentinel }]],
    [
      "unknown_scope",
      [sentinel, 42, "Manual", " manual ", { sourceScope: sentinel }],
    ],
    [
      "mixed_scope",
      [
        "mixed",
        "shared",
        "work+personal",
        "personal,work",
        ["manual", "work"],
        { sourceScope: ["manual", sentinel] },
      ],
    ],
    [
      "legacy_scope",
      [
        "legacy",
        "legacy-mail",
        "knowledge",
        "immich",
        "cluster",
        "feeds",
        "console-feeds",
        "events",
        "logs",
        "jobs",
      ],
    ],
  ] as const)("rejects %s before any callback", ([code, inputs]) =>
    Effect.gen(function* () {
      for (const input of inputs) {
        const deps = callbacks();
        const result = guardPersonalSourceBoundary(input, deps);
        expect(result).toMatchObject({ code, ok: false });
        expect(deps.adapter).not.toHaveBeenCalled();
        expect(deps.index).not.toHaveBeenCalled();
        expect(deps.fetch).not.toHaveBeenCalled();
        expect(deps.log).not.toHaveBeenCalled();
        expect(deps.store).not.toHaveBeenCalled();
        expect(yield* jsonBody(result)).not.toContain(sentinel);
        if (!result.ok) {
          expect(result.message).not.toContain(sentinel);
        }
      }
    })
  );

  it("admits only the exact manual scope", () => {
    const deps = callbacks();
    expect(admitPersonalSourceScope("manual")).toEqual({
      ok: true,
      scope: "manual",
    });
    expect(
      guardPersonalSourceBoundary({ sourceScope: "manual" }, deps)
    ).toEqual({
      ok: true,
      value: "synthetic result",
    });
    for (const callback of Object.values(deps)) {
      expect(callback).toHaveBeenCalledExactlyOnceWith();
    }
  });

  it("does not evaluate a scope getter", () => {
    const scope = vi.fn(() => sentinel);
    expect(
      admitPersonalSourceScope(
        Object.defineProperty({}, "sourceScope", { get: scope })
      )
    ).toMatchObject({ code: "unknown_scope", ok: false });
    expect(scope).not.toHaveBeenCalled();
  });

  it.effect(
    "redacts exceptions from a callback instead of logging or serializing them",
    () =>
      Effect.gen(function* () {
        const deps = callbacks();
        deps.adapter.mockImplementation(() => {
          // slop: simulate an adapter exception carrying private data
          throw new Error(sentinel, { cause: { private: sentinel } });
        });
        const result = guardPersonalSourceBoundary("manual", deps);
        expect(result).toEqual({
          code: "unavailable",
          message: "The personal desk is unavailable.",
          ok: false,
        });
        expect(yield* jsonBody(result)).not.toContain(sentinel);
        expect(deps.log).not.toHaveBeenCalled();
        expect(deps.store).not.toHaveBeenCalled();
      })
  );
});

describe("manual item payloads", () => {
  const create = {
    kind: "decision",
    sourceScope: "manual",
    title: "Portable lamp",
  };

  it("trims titles and accepts valid Gregorian due dates and optional fields", () => {
    expect(
      decodePersonalItemRequest(CreatePersonalItemRequest, {
        ...create,
        dueDate: "2028-02-29",
        title: " Portable lamp ",
      })
    ).toEqual({
      ok: true,
      value: { ...create, dueDate: "2028-02-29" },
    });
    expect(
      decodePersonalItemRequest(CreatePersonalItemRequest, create)
    ).toEqual({
      ok: true,
      value: create,
    });
    expect(
      decodePersonalItemRequest(UpdatePersonalItemRequest, {
        counterparty: null,
        dueDate: null,
        note: null,
        reviewedAt: null,
        status: "done",
      })
    ).toMatchObject({ ok: true, value: { dueDate: null, status: "done" } });
  });

  it.effect(
    "rejects malformed fields and client identity claims without echoing them",
    () =>
      Effect.gen(function* () {
        const deps = callbacks();
        for (const fields of [
          { title: "  " },
          { title: sentinel.repeat(8) },
          { dueDate: sentinel },
          { dueDate: "2027-02-29" },
          { dueDate: "2028-04-31" },
          { dueDate: "2028-2-09" },
          { note: sentinel.repeat(50) },
          { counterparty: sentinel.repeat(10) },
          { kind: sentinel },
          { status: sentinel },
          { owner: sentinel },
          { caller: sentinel },
          { user: sentinel },
        ]) {
          const result = decodePersonalItemRequest(CreatePersonalItemRequest, {
            ...create,
            ...fields,
          });
          if (result.ok) {
            guardPersonalSourceBoundary(result.value, deps);
          }
          expect(result).toEqual({
            code: "invalid_item",
            message: "The personal item is invalid.",
            ok: false,
          });
          expect(yield* jsonBody(result)).not.toContain(sentinel);
        }
        expect(deps.log).not.toHaveBeenCalled();
        expect(deps.store).not.toHaveBeenCalled();
        for (const fields of [{ owner: sentinel }, { sourceScope: "manual" }]) {
          expect(
            decodePersonalItemRequest(UpdatePersonalItemRequest, fields)
          ).toMatchObject({ code: "invalid_item", ok: false });
        }
      })
  );
});

describe("personal desk owner", () => {
  let authDir: string;
  const headers = (login: string, site = "same-origin") =>
    Headers.fromInput({
      "sec-fetch-site": site,
      "tailscale-user-login": login,
    });

  beforeEach(() => {
    authDir = mkdtempSync(path.join(tmpdir(), "console-personal-auth-"));
    writeFileSync(
      path.join(authDir, "users"),
      "owner=owner@example.test\nother=other@example.test\n"
    );
    writeFileSync(path.join(authDir, "tokens"), "owner=fixture-token\n");
  });

  afterEach(() => {
    rmSync(authDir, { force: true, recursive: true });
  });

  it.effect(
    "allows only the exact configured owner on a trusted same-origin tailnet request",
    () =>
      Effect.gen(function* () {
        const auth = { authDir, trustTailnetLogin: true };
        const ownerHeaders = headers("owner@example.test");
        expect(yield* isPersonalOwner(auth, ownerHeaders, "owner")).toBe(true);
        for (const [config, request, owner] of [
          [auth, Headers.empty, "owner"],
          [
            auth,
            Headers.fromInput({ authorization: "Bearer fixture-token" }),
            "owner",
          ],
          [auth, headers("other@example.test"), "owner"],
          [auth, ownerHeaders, ""],
          [auth, ownerHeaders, "Owner"],
          [auth, headers("owner@example.test", "cross-site"), "owner"],
          [
            auth,
            Headers.fromInput({ "tailscale-user-login": "owner@example.test" }),
            "owner",
          ],
          [{ ...auth, authDir: "" }, ownerHeaders, "owner"],
          [{ ...auth, trustTailnetLogin: false }, ownerHeaders, "owner"],
        ] as const) {
          expect(yield* isPersonalOwner(config, request, owner)).toBe(false);
        }
      }).pipe(Effect.provide(NodeFileSystem.layer))
  );

  it.effect("denies an ambiguous owner mapping", () =>
    Effect.gen(function* () {
      writeFileSync(
        path.join(authDir, "users"),
        "owner=owner@example.test\nowner=other@example.test\n"
      );
      expect(
        yield* isPersonalOwner(
          { authDir, trustTailnetLogin: true },
          headers("owner@example.test"),
          "owner"
        )
      ).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer))
  );
});

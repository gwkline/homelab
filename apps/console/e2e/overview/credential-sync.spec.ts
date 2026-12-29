import { Option, Schema } from "effect";
import { expect } from "playwright/test";
import type { Page, WebSocketRoute } from "playwright/test";

import { test } from "../parity/harness.ts";

const Fields = Schema.Record(Schema.String, Schema.Unknown);
const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Schema.Array(Fields), Fields]))
);
const decodeChunk = Schema.decodeUnknownOption(
  Schema.Struct({
    _tag: Schema.Literal("Chunk"),
    requestId: Schema.Union([Schema.String, Schema.Finite]),
    values: Schema.Array(Fields),
  })
);
const decodeRows = Schema.decodeUnknownOption(Schema.Array(Fields));

type Values = readonly Readonly<Record<string, unknown>>[];

const rewrite = (
  message: string,
  chunk: (requestId: number | string, values: Values) => Values
) =>
  `${message
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const frames = [Option.getOrThrow(decodeLine(line))].flat().map((frame) =>
        Option.match(decodeChunk(frame), {
          onNone: () => frame,
          onSome: ({ requestId, values }) => ({
            ...frame,
            values: chunk(requestId, values),
          }),
        })
      );
      return JSON.stringify(frames.length === 1 ? frames[0] : frames);
    })
    .join("\n")}\n`;

interface CredentialSync {
  failing?: number;
  lastUpdatedAt?: string | null;
  observed?: number;
  status?: "live" | "permission-denied" | "reconnecting";
  unknown?: number;
}

const sync = (data: CredentialSync = {}) => ({
  failing: 0,
  lastSuccessAt: "2026-12-28T00:00:00.000Z",
  lastUpdatedAt: "2026-12-28T01:00:00.000Z",
  observed: 29,
  reasons: data.failing
    ? [{ count: data.failing, reason: "SecretSyncedError" }]
    : [],
  status: "live",
  unknown: 0,
  ...data,
});

// Replaces the fixture's ExternalSecret aggregate and adds a ready controller.
const synthetic = async (page: Page, initial: ReturnType<typeof sync>) => {
  let current = initial;
  const streams: { socket: WebSocketRoute; requestId: number | string }[] = [];
  await page.routeWebSocket("**/rpc/external-secrets", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) =>
      socket.send(
        rewrite(String(message), (requestId) => {
          streams.push({ requestId, socket });
          return [{ ...current }];
        })
      )
    );
  });
  await page.routeWebSocket("**/rpc/workloads", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) =>
      socket.send(
        rewrite(String(message), (_, values) =>
          values.map((value) => {
            const rows = Option.getOrThrow(decodeRows(value.deployments));
            return {
              ...value,
              deployments: [
                ...rows,
                {
                  ...rows[0],
                  desiredReplicas: 1,
                  name: "external-secrets",
                  namespace: "external-secrets",
                  readyReplicas: 1,
                  uid: "synthetic-controller",
                },
              ],
            };
          })
        )
      )
    );
  });
  return (next: ReturnType<typeof sync>) => {
    current = next;
    for (const { requestId, socket } of streams) {
      socket.send(
        `${JSON.stringify({ _tag: "Chunk", requestId, values: [next] })}\n`
      );
    }
  };
};

for (const [device, viewport] of [
  ["mobile", { height: 844, width: 390 }],
  ["desktop", { height: 900, width: 1280 }],
] as const) {
  test.describe(`credential sync at ${device} width`, () => {
    test.use({ viewport });

    test("one incident beside a pod incident, through recovery", async ({
      console,
      page,
    }, testInfo) => {
      const publish = await synthetic(page, sync({ failing: 29 }));
      await page.goto(console.url);
      const overview = page.getByRole("link", {
        name: /Credential sync failing/u,
      });
      await expect(overview).toHaveCount(1);
      await expect(overview).toContainText(
        "29 of 29 ExternalSecrets failing to sync · Controller 1 of 1 ready"
      );
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("overview.png"),
      });
      await overview.click();
      await expect(page).toHaveURL(/\/issues\?selected=credential-sync$/u);
      const inspector = page.getByRole("region", {
        name: "Credential sync failing",
      });
      await expect(inspector).toContainText("Sync controllerController 1 of 1");
      await expect(inspector).toContainText("Safe next check");
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("issues.png"),
      });
      const width = await page.evaluate(() => document.body.scrollWidth);
      expect(width).toBeLessThanOrEqual(viewport.width);

      publish(sync({ failing: 3 }));
      await expect(inspector).toContainText("3 of 29 ExternalSecrets");
      publish(sync({ failing: 3, status: "reconnecting" }));
      await expect(inspector).toContainText("Last known counts, not current.");
      await expect(inspector).toContainText("3 of 29 ExternalSecrets");
      publish(sync());
      await expect(
        page.getByText("No credential sync failures at the last check.")
      ).toBeVisible();
      await expect(inspector).toHaveCount(0);
      await expect(page.locator(".credential-row")).toHaveCount(0);
      await expect(
        page.locator(".issues-row").filter({ hasText: "crashy" })
      ).toBeVisible();
    });

    for (const [name, data, message] of [
      [
        "denied",
        { lastUpdatedAt: null, observed: 0, status: "permission-denied" },
        "No access to credential sync data",
      ],
      ["unknown", { unknown: 29 }, "Credential sync status unknown"],
    ] as const) {
      test(`${name} evidence is not reported as healthy`, async ({
        console,
        page,
      }) => {
        await synthetic(page, sync(data));
        await page.goto(`${console.url}/issues?selected=credential-sync`);
        await expect(
          page.getByText(message).filter({ visible: true }).first()
        ).toBeVisible();
        await expect(
          page.getByText("No credential sync failures at the last check.")
        ).toHaveCount(0);
      });
    }

    test("healthy sync raises no incident", async ({ console, page }) => {
      await synthetic(page, sync());
      await page.goto(`${console.url}/issues?selected=credential-sync`);
      await expect(
        page.getByText("No credential sync failures at the last check.")
      ).toBeVisible();
      await page.goto(console.url);
      await expect(
        page.getByText(/(?:item needs|items need) attention/u).first()
      ).toBeVisible();
      await expect(page.getByText(/Credential sync failing/u)).toHaveCount(0);
    });
  });
}

import { Option, Schema } from "effect";
import type { Page, WebSocketRoute } from "playwright/test";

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
  status?: "live" | "permission-denied" | "reconnecting" | "unconfirmed";
  unknown?: number;
}

// The page reads evidence older than its freshness limit as paused.
const updatedAt = new Date().toISOString();

export const sync = (data: CredentialSync = {}) => ({
  failing: 0,
  lastSuccessAt: "2026-12-28T00:00:00.000Z",
  lastUpdatedAt: updatedAt,
  observed: 29,
  reasons: data.failing
    ? [{ count: data.failing, reason: "SecretSyncedError" }]
    : [],
  status: "live",
  unknown: 0,
  ...data,
});

// Replaces the fixture's ExternalSecret aggregate and adds a ready controller.
export const synthetic = async (
  page: Page,
  initial: ReturnType<typeof sync>
) => {
  let current = initial;
  const streams: { socket: WebSocketRoute; requestId: number | string }[] = [];
  let dropped = false;
  await page.routeWebSocket("**/rpc/external-secrets", async (socket) => {
    if (dropped) {
      await socket.close();
      return;
    }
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
  const publish = (next: ReturnType<typeof sync>) => {
    current = next;
    for (const { requestId, socket } of streams) {
      socket.send(
        `${JSON.stringify({ _tag: "Chunk", requestId, values: [next] })}\n`
      );
    }
  };
  // Closes the open watch and refuses new ones until restored.
  const drop = async () => {
    dropped = true;
    await Promise.all(streams.splice(0).map(({ socket }) => socket.close()));
  };
  const restore = () => {
    dropped = false;
  };
  return Object.assign(publish, { drop, restore });
};

// Readings that must never pass for healthy, and what Issues says of each.
export const unhealthy = [
  [
    "denied",
    { lastUpdatedAt: null, observed: 0, status: "permission-denied" },
    "No access to credential sync data",
  ],
  ["unknown", { unknown: 29 }, "Credential sync status unknown"],
  [
    "paused",
    { observed: 3, status: "reconnecting" },
    "Credential sync updates paused",
  ],
  [
    "unconfirmed",
    { observed: 3, status: "unconfirmed" },
    "Credential sync is not confirmed live",
  ],
] as const;

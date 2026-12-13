import { Duplex } from "node:stream";

import { Duration, Redacted } from "effect";

import type { PgConfig } from "./config.ts";
import { layer as liveLayer } from "./live.ts";
import {
  authOk,
  bindComplete,
  bindMessage,
  closeComplete,
  commandComplete,
  commandTag,
  dataRow,
  errorResponse,
  firstWord,
  parseComplete,
  parseMessage,
  parseStartupParameters,
  readCString,
  ready,
  rowDescription,
} from "./wire.ts";
import type { FakeQuery, FakeResponder } from "./wire.ts";

// A scripted PostgreSQL server on an in-memory stream, so the live layer can
// be exercised without a database. It answers the extended-query cycle the
// driver actually sends: startup, Parse/Bind/Describe/Execute, Sync, Close and
// Terminate.

export type {
  FakeAnswer,
  FakeColumn,
  FakeFailure,
  FakeQuery,
  FakeResponder,
  FakeRow,
  FakeRows,
} from "./wire.ts";

export interface FakePostgres {
  readonly queries: () => readonly FakeQuery[];
  readonly startupParameters: () => readonly ReadonlyMap<string, string>[];
  readonly transport: () => Duplex;
}

interface ConnectionState {
  readonly prepared: Map<string, string>;
  readonly portals: Map<string, FakeQuery>;
  readonly queries: FakeQuery[];
  readonly respond: FakeResponder;
  readonly socket: Duplex;
  readonly startups: ReadonlyMap<string, string>[];
  awaitingStartup: boolean;
  bound: boolean;
  buffer: Buffer;
  closeRequested: boolean;
  described: boolean;
  executed: FakeQuery | null;
  inTransaction: boolean;
  parsed: boolean;
}

const defaultResponder: FakeResponder = (query) => {
  const keyword = firstWord(query.text);
  return keyword === "SELECT"
    ? {
        _tag: "rows",
        columns: [{ name: "?column?" }],
        command: "SELECT 1",
        rows: [["1"]],
      }
    : {
        _tag: "rows",
        columns: [],
        command: keyword === "" ? "SELECT 0" : keyword,
        rows: [],
      };
};

const resetCycle = (state: ConnectionState): void => {
  state.parsed = false;
  state.bound = false;
  state.described = false;
  state.closeRequested = false;
  state.executed = null;
};

const appendResult = (state: ConnectionState, parts: Buffer[]): void => {
  const query = state.executed;
  if (query === null) {
    return;
  }
  state.queries.push(query);
  const keyword = firstWord(query.text);
  if (keyword === "BEGIN") {
    state.inTransaction = true;
  } else if (keyword === "COMMIT" || keyword === "ROLLBACK") {
    state.inTransaction = false;
  }
  const answer = state.respond(query);
  if (answer._tag === "error") {
    parts.push(errorResponse(answer));
    return;
  }
  if (state.described) {
    parts.push(rowDescription(answer.columns));
  }
  for (const row of answer.rows) {
    parts.push(dataRow(row));
  }
  parts.push(commandComplete(commandTag(query, answer)));
};

const flush = (state: ConnectionState): void => {
  const parts: Buffer[] = [];
  if (state.parsed) {
    parts.push(parseComplete);
  }
  if (state.bound) {
    parts.push(bindComplete);
  }
  if (state.closeRequested) {
    parts.push(closeComplete);
  }
  appendResult(state, parts);
  parts.push(ready(state.inTransaction ? "T" : "I"));
  state.socket.push(Buffer.concat(parts));
  resetCycle(state);
};

const handleMessage = (
  state: ConnectionState,
  tag: string,
  payload: Buffer
): void => {
  switch (tag) {
    case "P": {
      const message = parseMessage(payload);
      state.prepared.set(message.name, message.query);
      state.parsed = true;
      break;
    }
    case "B": {
      const message = bindMessage(payload);
      const text = state.prepared.get(message.statement);
      if (text !== undefined) {
        state.portals.set(message.portal, {
          parameters: message.parameters,
          text,
        });
      }
      state.bound = true;
      break;
    }
    case "D": {
      state.described = true;
      break;
    }
    case "E": {
      const portal = readCString(payload, 0);
      state.executed = state.portals.get(portal.value) ?? null;
      break;
    }
    case "C": {
      state.closeRequested = true;
      break;
    }
    case "S": {
      flush(state);
      break;
    }
    default: {
      break;
    }
  }
};

const startupStep = (state: ConnectionState): boolean => {
  if (state.buffer.length < 4) {
    return false;
  }
  const length = state.buffer.readInt32BE(0);
  if (state.buffer.length < length) {
    return false;
  }
  const payload = state.buffer.subarray(4, length);
  state.buffer = state.buffer.subarray(length);
  if (payload.readInt32BE(0) === 80_877_103) {
    state.socket.push(Buffer.from("N"));
    return true;
  }
  state.startups.push(parseStartupParameters(payload));
  state.awaitingStartup = false;
  state.socket.push(Buffer.concat([authOk, ready("I")]));
  return true;
};

const messageStep = (state: ConnectionState): boolean => {
  if (state.buffer.length < 5) {
    return false;
  }
  const tag = String.fromCodePoint(state.buffer.readUInt8(0));
  const length = state.buffer.readInt32BE(1);
  if (state.buffer.length < length + 1) {
    return false;
  }
  const payload = state.buffer.subarray(5, length + 1);
  state.buffer = state.buffer.subarray(length + 1);
  handleMessage(state, tag, payload);
  return true;
};

const consume = (state: ConnectionState, chunk: Buffer): void => {
  state.buffer = Buffer.concat([state.buffer, chunk]);
  for (;;) {
    const step = state.awaitingStartup
      ? startupStep(state)
      : messageStep(state);
    if (!step) {
      return;
    }
  }
};

const connection = (
  respond: FakeResponder,
  queries: FakeQuery[],
  startups: ReadonlyMap<string, string>[]
): Duplex => {
  let state: ConnectionState | null = null;
  const socket = new Duplex({
    read() {
      // The fake pushes responses directly; there is nothing to pull.
    },
    write(chunk: Buffer, _encoding, callback) {
      if (state !== null) {
        consume(state, Buffer.from(chunk));
      }
      callback();
    },
  });
  state = {
    awaitingStartup: true,
    bound: false,
    buffer: Buffer.alloc(0),
    closeRequested: false,
    described: false,
    executed: null,
    inTransaction: false,
    parsed: false,
    portals: new Map(),
    prepared: new Map(),
    queries,
    respond,
    socket,
    startups,
  };
  return socket;
};

export const fakePostgres = (
  responder: FakeResponder = defaultResponder
): FakePostgres => {
  const queries: FakeQuery[] = [];
  const startups: ReadonlyMap<string, string>[] = [];
  return {
    queries: () => queries,
    startupParameters: () => startups,
    transport: () => connection(responder, queries, startups),
  };
};

export const testConfig = (overrides: Partial<PgConfig> = {}): PgConfig => ({
  acquireTimeout: Duration.seconds(1),
  applicationName: "pg-test",
  connectTimeout: Duration.seconds(1),
  idleTimeout: Duration.seconds(10),
  maxConnections: 2,
  minConnections: 0,
  multiplex: false,
  ssl: false,
  statementTimeout: Duration.seconds(5),
  url: Redacted.make("postgresql://test@fake/fake"),
  ...overrides,
});

export const fakeLayer = (
  fake: FakePostgres,
  config: PgConfig = testConfig()
) => liveLayer(config, { transport: fake.transport });

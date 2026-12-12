// The subset of the PostgreSQL v3 wire protocol the fake server needs to
// read requests and write answers. Kept separate from the scripted server so
// each piece stays small and testable.

export interface FakeQuery {
  readonly text: string;
  readonly parameters: readonly (string | null)[];
}

export interface FakeColumn {
  readonly name: string;
  readonly typeOid?: number;
}

export type FakeRow = readonly (string | null)[];

export interface FakeRows {
  readonly _tag: "rows";
  readonly columns: readonly FakeColumn[];
  readonly rows: readonly FakeRow[];
  readonly command?: string;
}

export interface FakeFailure {
  readonly _tag: "error";
  readonly message: string;
  readonly code: string;
}

export type FakeAnswer = FakeRows | FakeFailure;
export type FakeResponder = (query: FakeQuery) => FakeAnswer;

export const int16 = (value: number): Buffer => {
  const bytes = Buffer.allocUnsafe(2);
  bytes.writeInt16BE(value);
  return bytes;
};

export const int32 = (value: number): Buffer => {
  const bytes = Buffer.allocUnsafe(4);
  bytes.writeInt32BE(value);
  return bytes;
};

export const cstring = (value: string): Buffer => Buffer.from(`${value}\0`);

export const backend = (tag: string, payload: Buffer): Buffer => {
  const header = Buffer.allocUnsafe(5);
  header.write(tag, 0, "latin1");
  header.writeInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
};

export const authOk = backend("R", int32(0));
export const parseComplete = backend("1", Buffer.alloc(0));
export const bindComplete = backend("2", Buffer.alloc(0));
export const closeComplete = backend("3", Buffer.alloc(0));

export const ready = (status: string): Buffer =>
  backend("Z", Buffer.from(status, "latin1"));

export const rowDescription = (columns: readonly FakeColumn[]): Buffer =>
  backend(
    "T",
    Buffer.concat([
      int16(columns.length),
      ...columns.map((column) =>
        Buffer.concat([
          cstring(column.name),
          int32(0),
          int16(0),
          // The driver asks for binary results; text's binary form is its
          // UTF-8 bytes, so a text column stays readable.
          int32(column.typeOid ?? 25),
          int16(-1),
          int32(-1),
          int16(1),
        ])
      ),
    ])
  );

export const dataRow = (values: FakeRow): Buffer =>
  backend(
    "D",
    Buffer.concat([
      int16(values.length),
      ...values.map((value) =>
        value === null
          ? int32(-1)
          : Buffer.concat([int32(Buffer.byteLength(value)), Buffer.from(value)])
      ),
    ])
  );

export const commandComplete = (tag: string): Buffer =>
  backend("C", Buffer.from(`${tag}\0`));

export const errorResponse = (failure: FakeFailure): Buffer =>
  backend(
    "E",
    Buffer.concat([
      Buffer.from(`SERROR\0C${failure.code}\0M`),
      Buffer.from(`${failure.message}\0\0`),
    ])
  );

interface Cursor {
  readonly next: number;
  readonly value: string;
}

export const readCString = (payload: Buffer, offset: number): Cursor => {
  const end = payload.indexOf(0, offset);
  return end === -1
    ? {
        next: payload.length,
        value: payload.subarray(offset).toString("utf-8"),
      }
    : { next: end + 1, value: payload.subarray(offset, end).toString("utf-8") };
};

export const parseStartupParameters = (
  payload: Buffer
): ReadonlyMap<string, string> => {
  const parameters = new Map<string, string>();
  let offset = 4;
  while (offset < payload.length) {
    const key = readCString(payload, offset);
    if (key.value === "") {
      return parameters;
    }
    const value = readCString(payload, key.next);
    parameters.set(key.value, value.value);
    offset = value.next;
  }
  return parameters;
};

export interface ParseMessage {
  readonly name: string;
  readonly query: string;
}

export const parseMessage = (payload: Buffer): ParseMessage => {
  const name = readCString(payload, 0);
  const query = readCString(payload, name.next);
  return { name: name.value, query: query.value };
};

export interface BindMessage {
  readonly parameters: readonly (string | null)[];
  readonly portal: string;
  readonly statement: string;
}

export const bindMessage = (payload: Buffer): BindMessage => {
  const portal = readCString(payload, 0);
  const statement = readCString(payload, portal.next);
  let offset = statement.next;
  const formatCount = payload.readInt16BE(offset);
  offset += 2 + formatCount * 2;
  const parameterCount = payload.readInt16BE(offset);
  offset += 2;
  const parameters: (string | null)[] = [];
  for (let index = 0; index < parameterCount; index += 1) {
    const size = payload.readInt32BE(offset);
    offset += 4;
    if (size === -1) {
      parameters.push(null);
    } else {
      parameters.push(
        payload.subarray(offset, offset + size).toString("utf-8")
      );
      offset += size;
    }
  }
  return { parameters, portal: portal.value, statement: statement.value };
};

export const firstWord = (text: string): string =>
  text.trim().split(/\s+/u)[0]?.toUpperCase() ?? "";

export const commandTag = (query: FakeQuery, answer: FakeRows): string =>
  answer.command ?? `${firstWord(query.text)} ${answer.rows.length}`;

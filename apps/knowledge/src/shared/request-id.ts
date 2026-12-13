import { randomUUID } from "node:crypto";

import { Context, Schema } from "effect";

// A caller-supplied request id is only accepted when it is a short token the
// logs can carry; anything else is replaced rather than reflected.
export const RequestIdPattern = Schema.String.check(
  Schema.isPattern(/^[\w.-]{8,128}$/u)
);

export class RequestId extends Context.Service<RequestId, string>()(
  "knowledge/RequestId"
) {}

// Keep a well-formed caller id for correlation; otherwise mint one. The mint
// function is injectable so tests stay deterministic.
export const requestIdFrom = (
  header: string | undefined,
  mint: () => string = () => `req_${randomUUID()}`
): string =>
  header !== undefined && Schema.is(RequestIdPattern)(header) ? header : mint();

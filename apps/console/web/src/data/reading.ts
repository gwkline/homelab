// The one way every page reads data off the UiRpc services: a reading
// keeps the last-known value through a transport failure (the
// platform's AsyncResult carries the previous success on Failure — the
// convention is to keep showing it, never to blank the page), a state
// vocabulary shared with the freshness chrome, and the timestamp the
// data is "as of", taken from the server's own envelope so a reconnect
// cannot forge freshness.
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

// The transport-and-fold view of one query. "reconnecting" is the
// fold's own report, carried in the data, as is "unconfirmed" (updates
// arrive, but the watch has not yet shown it is healthy); "denied" is the fold's
// permanent refusal, also carried in the data — the freshness chrome
// owns that story; "down" is the transport's failure, with the
// last-known data still shown.
type DataState =
  | "connecting"
  | "denied"
  | "down"
  | "live"
  | "reconnecting"
  | "unconfirmed";

// What every page renders from: the data it has (or last had), the
// state, and the instant that data is "as of" — null until the server
// has said anything at all.
export interface Reading<A> {
  readonly asOf: string | null;
  readonly data: A | null;
  readonly state: DataState;
}

// The envelope every stream RPC carries (the api package's watch
// shape): the fold's own status and the last event's time. The fold's
// word survives transport reconnects because the server says so in
// the data — the UI never invents a fresher state than the server
// reported.
export interface EnvelopeLike {
  readonly lastUpdatedAt: string | null;
  readonly status:
    | "live"
    | "permission-denied"
    | "reconnecting"
    | "unconfirmed";
}

const stateOfEnvelope = (status: EnvelopeLike["status"]): DataState => {
  if (status === "permission-denied") {
    return "denied";
  }
  return status;
};

const fromEnvelope = <A extends EnvelopeLike>(envelope: A): Reading<A> => ({
  asOf: envelope.lastUpdatedAt,
  data: envelope,
  state: stateOfEnvelope(envelope.status),
});

// A stream query's reading. Failure is not a blank page: the previous
// success is the last-known data, shown with the down state so the
// banner says why it is stale.
export const readStream = <A extends EnvelopeLike, E>(
  result: AsyncResult.AsyncResult<A, E>
): Reading<A> => {
  if (AsyncResult.isSuccess(result)) {
    const reading = fromEnvelope(result.value);
    // A dropped connection keeps the last value and marks it waiting.
    return result.waiting && reading.state === "live"
      ? { ...reading, state: "reconnecting" }
      : reading;
  }
  if (AsyncResult.isFailure(result)) {
    const previous = Option.getOrNull(result.previousSuccess);
    return previous === null
      ? { asOf: null, data: null, state: "down" }
      : { ...fromEnvelope(previous.value), state: "down" };
  }
  return { asOf: null, data: null, state: "connecting" };
};

// A plain query's reading (no envelope inside the value): success is
// live, failure keeps the previous value with the down state.
export const readQuery = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): Reading<A> => {
  if (AsyncResult.isSuccess(result)) {
    return { asOf: null, data: result.value, state: "live" };
  }
  if (AsyncResult.isFailure(result)) {
    const previous = Option.getOrNull(result.previousSuccess);
    return {
      asOf: null,
      data: previous === null ? null : previous.value,
      state: "down",
    };
  }
  return { asOf: null, data: null, state: "connecting" };
};

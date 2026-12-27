// Manual-only trip checklists, opaque document references and commitments that
// exist only once the owner accepts them. Pure: nothing is stored or delivered.
import { Option, Result, Schema } from "effect";

import { legInstant, preparationDate } from "./travel-dates.ts";
import { TravelCommand } from "./travel-schema.ts";
import type {
  Accept,
  AddItem,
  AddReference,
  Cancel,
  Commitment,
  DocumentReference,
  MarkItem,
  Propose,
  Reject,
  SetTrip,
  TravelRejection,
  TravelState,
} from "./travel-schema.ts";

type Outcome = Result.Result<TravelState, TravelRejection>;

const fail = (reason: TravelRejection): Outcome => Result.fail(reason);
const next = (state: TravelState, change: Partial<TravelState>): Outcome =>
  Result.succeed({ ...state, ...change, revision: state.revision + 1 });

const replace = <A extends { readonly id: string }>(
  list: readonly A[],
  value: A
) => list.map((entry) => (entry.id === value.id ? value : entry));

const setTrip = (state: TravelState, input: typeof SetTrip.Type): Outcome => {
  const departure = legInstant(input.departure);
  const back = legInstant(input.return);
  if (departure === null || back === null) {
    return fail("invalid-time");
  }
  return back <= departure
    ? fail("return-before-departure")
    : next(state, {
        trip: { departure: input.departure, return: input.return },
      });
};

const addItem = (state: TravelState, input: typeof AddItem.Type): Outcome =>
  next(state, {
    items: [
      ...state.items,
      {
        done: false,
        id: `item-${state.items.length + 1}`,
        leadDays: input.leadDays,
        title: input.title.trim(),
      },
    ],
  });

const markItem = (state: TravelState, input: typeof MarkItem.Type): Outcome => {
  const found = state.items.find((entry) => entry.id === input.itemId);
  return found === undefined
    ? fail("out-of-scope")
    : next(state, {
        items: replace(state.items, { ...found, done: input.done }),
      });
};

const addReference = (
  state: TravelState,
  input: typeof AddReference.Type
): Outcome =>
  state.references.some((entry) => entry.ref === input.ref)
    ? fail("duplicate")
    : next(state, {
        references: [
          ...state.references,
          {
            expiresOn: input.expiresOn,
            group: input.group.trim(),
            id: `reference-${state.references.length + 1}`,
            ref: input.ref,
            revoked: false,
            version: 1,
          },
        ],
      });

// Ids resolve only inside this trip's own records.
const changeReference = (
  state: TravelState,
  referenceId: string,
  change: (reference: DocumentReference) => DocumentReference
): Outcome => {
  const found = state.references.find((entry) => entry.id === referenceId);
  if (found === undefined) {
    return fail("out-of-scope");
  }
  return found.revoked
    ? fail("revoked-evidence")
    : next(state, { references: replace(state.references, change(found)) });
};

export const evidenceProblem = (
  state: TravelState,
  commitment: Pick<Commitment, "referenceId" | "referenceVersion">
): "missing-evidence" | "revoked-evidence" | "changed-evidence" | null => {
  const reference = state.references.find(
    (entry) => entry.id === commitment.referenceId
  );
  if (reference === undefined) {
    return "missing-evidence";
  }
  if (reference.revoked) {
    return "revoked-evidence";
  }
  return reference.version === commitment.referenceVersion
    ? null
    : "changed-evidence";
};

export const activeCommitment = (state: TravelState, itemId: string) =>
  state.commitments.find(
    (entry) =>
      entry.itemId === itemId &&
      (entry.status === "proposed" || entry.status === "accepted")
  );

const propose = (state: TravelState, input: typeof Propose.Type): Outcome => {
  if (state.trip === null) {
    return fail("no-trip");
  }
  if (!state.items.some((entry) => entry.id === input.itemId)) {
    return fail("out-of-scope");
  }
  if (activeCommitment(state, input.itemId) !== undefined) {
    return fail("duplicate");
  }
  const reference = state.references.find(
    (entry) => entry.id === input.referenceId
  );
  if (input.referenceId !== null && reference === undefined) {
    return fail("out-of-scope");
  }
  if (reference?.revoked === true) {
    return fail("revoked-evidence");
  }
  return next(state, {
    commitments: [
      ...state.commitments,
      {
        dueOn: null,
        id: `commitment-${state.commitments.length + 1}`,
        itemId: input.itemId,
        referenceId: input.referenceId,
        referenceVersion: reference?.version ?? null,
        status: "proposed",
      },
    ],
  });
};

const decide = (
  state: TravelState,
  input: typeof Accept.Type | typeof Reject.Type | typeof Cancel.Type
): Outcome => {
  const found = state.commitments.find(
    (entry) => entry.id === input.commitmentId
  );
  if (found === undefined) {
    return fail("out-of-scope");
  }
  const required = input.type === "Cancel" ? "accepted" : "proposed";
  if (found.status !== required) {
    return fail("already-decided");
  }
  if (input.type !== "Accept") {
    const status = input.type === "Reject" ? "rejected" : "cancelled";
    return next(state, {
      commitments: replace(state.commitments, { ...found, status }),
    });
  }
  const problem = evidenceProblem(state, found);
  if (problem !== null) {
    return fail(problem);
  }
  const item = state.items.find((entry) => entry.id === found.itemId);
  if (item === undefined || state.trip === null) {
    return fail("no-trip");
  }
  return next(state, {
    commitments: replace(state.commitments, {
      ...found,
      dueOn: preparationDate(state.trip, item.leadDays),
      status: "accepted",
    }),
  });
};

const run = (state: TravelState, input: TravelCommand): Outcome => {
  switch (input.type) {
    case "SetTrip": {
      return setTrip(state, input);
    }
    case "AddItem": {
      return addItem(state, input);
    }
    case "MarkItem": {
      return markItem(state, input);
    }
    case "AddReference": {
      return addReference(state, input);
    }
    case "ReviseReference": {
      // Saving the same date is not new evidence; pending proposals stand.
      const unchanged = state.references.some(
        (entry) =>
          entry.id === input.referenceId &&
          !entry.revoked &&
          entry.expiresOn === input.expiresOn
      );
      if (unchanged) {
        return Result.succeed(state);
      }
      return changeReference(state, input.referenceId, (reference) => ({
        ...reference,
        expiresOn: input.expiresOn,
        version: reference.version + 1,
      }));
    }
    case "RevokeReference": {
      return changeReference(state, input.referenceId, (reference) => ({
        ...reference,
        revoked: true,
      }));
    }
    case "Propose": {
      return propose(state, input);
    }
    default: {
      return decide(state, input);
    }
  }
};

// The scope marker is read before anything else in the input is looked at.
const Scoped = Schema.Struct({ scope: Schema.Literal("manual") });

export const applyTravel = (state: TravelState, input: unknown): Outcome => {
  if (Option.isNone(Schema.decodeUnknownOption(Scoped)(input))) {
    return fail("out-of-scope");
  }
  const decoded = Schema.decodeUnknownOption(TravelCommand)(input, {
    onExcessProperty: "error",
  });
  if (Option.isNone(decoded)) {
    return fail("invalid");
  }
  return decoded.value.expectedRevision === state.revision
    ? run(state, decoded.value)
    : fail("conflicting-version");
};

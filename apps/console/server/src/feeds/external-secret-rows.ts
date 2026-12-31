import type { ExternalSecretsWatch } from "@homelab/api/external-secrets";
import type { ResourceEvent } from "@homelab/k8s/errors";

type Row = ExternalSecretsWatch["secrets"]["rows"][number];

// An undecodable row may carry only a uid, or nothing that identifies it.
const named = (row: Row) => !row.name.startsWith("#");
const anonymous = (row: Row) => !named(row) && row.uid === "";
const sameName = (row: Row, other: Row) =>
  named(row) && row.namespace === other.namespace && row.name === other.name;
// A placeholder was recorded under its uid and whatever namespace it came with.
const placeholderFor = (row: Row, other: Row) =>
  !named(row) &&
  row.uid !== "" &&
  row.uid === other.uid &&
  (row.namespace === "" || row.namespace === other.namespace);

// Nothing tells anonymous rows apart, so no event can prove one is gone: they
// stay until the next snapshot.
const applyAnonymous = (
  rows: readonly Row[],
  type: "ADDED" | "MODIFIED" | "DELETED",
  value: Row
) => {
  if (type === "DELETED" || (type === "MODIFIED" && rows.some(anonymous))) {
    return rows;
  }
  return [...rows, value];
};

export const applySecretEvent = (
  rows: readonly Row[],
  event: ResourceEvent<Row>
): readonly Row[] => {
  if (event.type === "SYNC") {
    return event.values;
  }
  const { type, value } = event;
  if (anonymous(value)) {
    return applyAnonymous(rows, type, value);
  }
  if (type === "DELETED") {
    // A name is reused, so only the uid proves which object went. Without
    // it the row stays until the next list.
    if (value.uid === "") {
      return rows;
    }
    // Only a row whose every recorded field the deletion carries.
    return rows.filter(
      (row) =>
        !placeholderFor(row, value) &&
        !(sameName(row, value) && row.uid === value.uid)
    );
  }
  if (named(value)) {
    return [
      ...rows.filter(
        (row) => !sameName(row, value) && !placeholderFor(row, value)
      ),
      value,
    ];
  }
  // Without its name, a change cannot speak for a named row.
  if (rows.some((row) => named(row) && row.uid === value.uid)) {
    return rows;
  }
  return [...rows.filter((row) => !placeholderFor(row, value)), value];
};

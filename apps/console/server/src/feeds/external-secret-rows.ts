import type { ExternalSecretsWatch } from "@homelab/api/external-secrets";
import type { ResourceEvent } from "@homelab/k8s/errors";

type Row = ExternalSecretsWatch["secrets"]["rows"][number];

// An undecodable row may carry only a uid, or nothing that identifies it.
const named = (row: Row) => !row.name.startsWith("#");
const anonymous = (row: Row) => !named(row) && row.uid === "";
const sameName = (row: Row, other: Row) =>
  named(row) && row.namespace === other.namespace && row.name === other.name;
const placeholderFor = (row: Row, uid: string) =>
  !named(row) && uid !== "" && row.uid === uid;

// The one row a uid alone refers to: its placeholder, else the only named row
// carrying it. A uid shared by several names identifies none of them.
const holderOf = (rows: readonly Row[], uid: string) => {
  const holders = rows.filter((row) => row.uid === uid);
  return (
    holders.find((row) => !named(row)) ??
    (holders.length === 1 ? holders[0] : undefined)
  );
};

// Anonymous rows are interchangeable, so only their number is kept right.
const applyAnonymous = (
  rows: readonly Row[],
  type: "ADDED" | "MODIFIED" | "DELETED",
  value: Row
) => {
  const at = rows.findIndex(anonymous);
  if (type === "DELETED") {
    return rows.filter((_, index) => index !== at);
  }
  return type === "MODIFIED" && at !== -1 ? rows : [...rows, value];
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
    const held = named(value) ? undefined : holderOf(rows, value.uid);
    return rows.filter(
      (row) =>
        row !== held &&
        !placeholderFor(row, value.uid) &&
        !(sameName(row, value) && row.uid === value.uid)
    );
  }
  if (named(value)) {
    return [
      ...rows.filter(
        (row) => !sameName(row, value) && !placeholderFor(row, value.uid)
      ),
      value,
    ];
  }
  const held = holderOf(rows, value.uid);
  return [
    ...rows.filter((row) => row !== held),
    held === undefined
      ? value
      : { ...value, name: held.name, namespace: held.namespace },
  ];
};

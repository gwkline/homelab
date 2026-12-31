// The one rule for what confirms rows, whichever way they were read. They go
// live on it, so anything short of what is asked here only shows what it says.
import type { ObjectRef } from "./decode.ts";
import type { WatchItem } from "./watch-event.ts";

const given = (text: string | undefined): boolean =>
  text !== undefined && text.trim() !== "";

// `listed` is what the current list holds; a cluster-scoped object has no
// namespace to name.
export const confirms = <A>(
  item: WatchItem<A>,
  listed: readonly ObjectRef[],
  clusterScoped: boolean
): boolean => {
  if (!("ref" in item)) {
    return item.resourceVersion !== undefined;
  }
  const { name, namespace, uid } = item.ref;
  const whole =
    given(name) && given(uid) && (clusterScoped || given(namespace));
  if (item.type === "DELETED") {
    return (
      whole &&
      listed.some(
        (held) =>
          held.name === name && held.namespace === namespace && held.uid === uid
      )
    );
  }
  return whole && item.resourceVersion !== undefined;
};

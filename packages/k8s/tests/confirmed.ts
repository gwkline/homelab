import { isUnconfirmed } from "@homelab/k8s/errors";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { Stream } from "effect";

// A watch without the rows listed ahead of it, for asserting on its own.
export const confirmed = <A, E, R>(
  watch: Stream.Stream<ResourceEvent<A>, E, R>
) => Stream.filter(watch, (event) => !isUnconfirmed(event));

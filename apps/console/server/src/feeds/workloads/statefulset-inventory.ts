import type { StatefulSetInventory } from "@homelab/api/workloads";
import type { StatefulSet } from "@homelab/domain/statefulset";

export const statefulSetInventoryOf = (
  row: StatefulSet
): StatefulSetInventory => ({
  created: row.created,
  desiredReplicas: row.replicas,
  name: row.name,
  namespace: row.namespace,
  readyReplicas: row.readyReplicas,
  // Classify the runtime without exposing private image names.
  runsT3Code: row.containers.some(({ image }) =>
    image.toLowerCase().includes("t3code")
  ),
  ...(row.uid === undefined ? {} : { uid: row.uid }),
  updateStrategy: row.updateStrategy,
});

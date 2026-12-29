import { Schema } from "effect";

const optional = Schema.optionalKey;
const strings = Schema.Array(Schema.String);
const stringMap = Schema.Record(Schema.String, Schema.String);
const owner = Schema.Struct({
  controller: optional(Schema.Boolean),
  kind: Schema.String,
  name: Schema.String,
  uid: Schema.String,
});
const metadata = Schema.Struct({
  deletionTimestamp: optional(Schema.String),
  labels: optional(stringMap),
  name: Schema.String,
  ownerReferences: optional(Schema.Array(owner)),
  uid: optional(Schema.String),
});
const namespaced = Schema.Struct({
  ...metadata.fields,
  namespace: Schema.String,
});
const condition = Schema.Struct({
  lastHeartbeatTime: optional(Schema.String),
  status: Schema.Literals(["True", "False", "Unknown"]),
  type: Schema.String,
});
const container = Schema.Struct({
  resources: optional(Schema.Struct({ requests: optional(stringMap) })),
  restartPolicy: optional(Schema.String),
});
const named = Schema.Struct({ name: Schema.String });
const requirement = Schema.Struct({
  key: Schema.String,
  operator: Schema.String,
  values: optional(strings),
});
const backend = Schema.Struct({ service: optional(named) });

const node = Schema.Struct({
  metadata,
  spec: optional(
    Schema.Struct({
      taints: optional(
        Schema.Array(
          Schema.Struct({ effect: Schema.String, key: Schema.String })
        )
      ),
      unschedulable: optional(Schema.Boolean),
    })
  ),
  status: optional(
    Schema.Struct({
      allocatable: optional(stringMap),
      conditions: optional(Schema.Array(condition)),
    })
  ),
});
const pod = Schema.Struct({
  metadata: namespaced,
  spec: Schema.Struct({
    containers: Schema.Array(container),
    initContainers: optional(Schema.Array(container)),
    nodeName: optional(Schema.String),
    overhead: optional(stringMap),
    resources: optional(Schema.Struct({ requests: optional(stringMap) })),
    volumes: optional(
      Schema.Array(
        Schema.Struct({
          hostPath: optional(Schema.Unknown),
          persistentVolumeClaim: optional(
            Schema.Struct({ claimName: Schema.String })
          ),
        })
      )
    ),
  }),
  status: optional(
    Schema.Struct({
      conditions: optional(Schema.Array(condition)),
      phase: optional(Schema.String),
    })
  ),
});
const controller = Schema.Struct({
  metadata: namespaced,
  spec: optional(Schema.Struct({ replicas: optional(Schema.Natural) })),
});
const route = Schema.Struct({
  metadata: namespaced,
  spec: optional(
    Schema.Struct({
      defaultBackend: optional(backend),
      rules: optional(
        Schema.Array(
          Schema.Struct({
            http: optional(
              Schema.Struct({
                paths: Schema.Array(Schema.Struct({ backend })),
              })
            ),
          })
        )
      ),
    })
  ),
});
const endpoints = Schema.Struct({
  endpoints: Schema.Array(
    Schema.Struct({
      conditions: optional(
        Schema.Struct({
          ready: optional(Schema.Boolean),
          terminating: optional(Schema.Boolean),
        })
      ),
      nodeName: optional(Schema.String),
      targetRef: optional(
        Schema.Struct({
          kind: optional(Schema.String),
          uid: optional(Schema.String),
        })
      ),
    })
  ),
  metadata: namespaced,
});
const volume = Schema.Struct({
  metadata,
  spec: Schema.Struct({
    capacity: optional(stringMap),
    hostPath: optional(Schema.Unknown),
    local: optional(Schema.Unknown),
    nodeAffinity: optional(
      Schema.Struct({
        required: optional(
          Schema.Struct({
            nodeSelectorTerms: Schema.Array(
              Schema.Struct({
                matchExpressions: optional(Schema.Array(requirement)),
                matchFields: optional(Schema.Array(requirement)),
              })
            ),
          })
        ),
      })
    ),
  }),
});
const claim = Schema.Struct({
  metadata: namespaced,
  spec: optional(Schema.Struct({ volumeName: optional(Schema.String) })),
  status: optional(
    Schema.Struct({
      capacity: optional(stringMap),
      phase: optional(Schema.String),
    })
  ),
});
const lease = Schema.Struct({
  metadata,
  spec: optional(Schema.Struct({ renewTime: optional(Schema.String) })),
});

export const FleetObservations = Schema.Struct({
  claims: Schema.Array(claim),
  deployments: Schema.Array(controller),
  endpointSlices: Schema.Array(endpoints),
  ingresses: Schema.Array(route),
  leases: Schema.Array(lease),
  nodes: Schema.Array(node),
  pods: Schema.Array(pod),
  replicaSets: Schema.Array(controller),
  services: Schema.Array(Schema.Struct({ metadata: namespaced })),
  statefulSets: Schema.Array(controller),
  volumes: Schema.Array(volume),
});
export type FleetObservations = typeof FleetObservations.Type;

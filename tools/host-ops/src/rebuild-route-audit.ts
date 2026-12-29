import { parseAllDocuments } from "yaml";

const RETIRED_APPS: ReadonlySet<string> = new Set([
  "grafana",
  "headlamp",
  "cloudbeaver",
]);

export const RETIRED_ROUTE_KEYS: ReadonlySet<string> = new Set([
  ...[...RETIRED_APPS].flatMap((app) => [
    `Ingress/agents/${app}`,
    `Service/agents/${app}`,
    `NetworkPolicy/agents/allow-tailscale-to-${app}`,
  ]),
  "Service/agents/cloudbeaver-headless",
  "NetworkPolicy/agents/cloudbeaver-egress-db-only",
  "NetworkPolicy/agents/grafana-egress",
  "NetworkPolicy/agents/headlamp-egress",
  "NetworkPolicy/agents/headlamp-kube-api",
]);

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};

const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const string = (value: unknown): string =>
  typeof value === "string" ? value : "";

const APP_LABELS = ["app", "app.kubernetes.io/name"] as const;

interface Resource {
  readonly endpoints: readonly unknown[];
  readonly key: string;
  readonly kind: string;
  readonly metadata: Fields;
  readonly name: string;
  readonly namespace: string;
  readonly spec: Fields;
}

const resource = (value: unknown): Resource => {
  const {
    endpoints,
    kind: rawKind,
    metadata: rawMetadata,
    spec,
  } = fields(value);
  const metadata = fields(rawMetadata);
  const name = string(metadata.name);
  const namespace = string(metadata.namespace) || "default";
  const kind = string(rawKind);
  if (!kind || !name) {
    throw new Error("Inventory contains a resource without kind or name");
  }
  return {
    endpoints: list(endpoints),
    key: `${kind}/${namespace}/${name}`,
    kind,
    metadata,
    name,
    namespace,
    spec: fields(spec),
  };
};

const renderedResources = (yaml: string): readonly Resource[] =>
  parseAllDocuments(yaml).flatMap((doc) => {
    if (doc.errors.length > 0) {
      throw new Error("Invalid rendered YAML");
    }
    const value: unknown = doc.toJSON();
    return value === null ? [] : [resource(value)];
  });

const liveResources = (json: string): readonly Resource[] => {
  const { kind, items } = fields(JSON.parse(json));
  if (kind !== "List" || !Array.isArray(items)) {
    throw new Error("Expected a Kubernetes List");
  }
  return items.map(resource);
};

interface Backend {
  readonly location: string;
  readonly service: string;
}

const backends = ({ spec }: Resource): readonly Backend[] => {
  const backend = (location: string, value: unknown): Backend => ({
    location,
    service: string(fields(fields(value).service).name),
  });
  const defaults =
    spec.defaultBackend === undefined
      ? []
      : [backend("defaultBackend", spec.defaultBackend)];
  return [
    ...defaults,
    ...list(spec.rules).flatMap((rule, index) =>
      list(fields(fields(rule).http).paths).map((route, path) =>
        backend(`rules[${index}].paths[${path}]`, fields(route).backend)
      )
    ),
  ];
};

type RouteStatus =
  | "missing_backend"
  | "pending_deletion"
  | "reused_identity"
  | "still_live_dependency"
  | "unknown";

interface RouteFinding {
  readonly detail: string;
  readonly status: RouteStatus;
}

interface PolicyFinding {
  readonly apps: readonly string[];
  readonly key: string;
  readonly scope: "shared/unverified" | "standalone retired identity";
}

const podSelectors = ({ spec }: Resource): readonly Fields[] => [
  fields(spec.podSelector),
  ...[...list(spec.ingress), ...list(spec.egress)].flatMap((rule) => {
    const { from, to } = fields(rule);
    return [...list(from), ...list(to)].map((peer) =>
      fields(fields(peer).podSelector)
    );
  }),
];

const retiredSelectorValues = (selector: Fields): readonly string[] =>
  [
    ...APP_LABELS.map((key) => string(fields(selector.matchLabels)[key])),
    ...list(selector.matchExpressions).flatMap((expression) => {
      const { key, operator, values } = fields(expression);
      return APP_LABELS.some((label) => label === key) &&
        (operator === "In" || operator === "NotIn")
        ? list(values).map(string)
        : [];
    }),
  ].filter((value) => RETIRED_APPS.has(value));

const selectsOnlyRetiredApps = (selector: Fields): boolean =>
  APP_LABELS.some((key) =>
    RETIRED_APPS.has(string(fields(selector.matchLabels)[key]))
  ) ||
  list(selector.matchExpressions).some((expression) => {
    const { key, operator, values } = fields(expression);
    const apps = list(values);
    return (
      APP_LABELS.some((label) => label === key) &&
      operator === "In" &&
      apps.length > 0 &&
      apps.every((app) => RETIRED_APPS.has(string(app)))
    );
  });

const terminating = (item: Resource | undefined): boolean =>
  string(item?.metadata.deletionTimestamp).length > 0;

const podMatches = (pod: Resource, service: Resource): boolean => {
  const selector = Object.entries(fields(service.spec.selector));
  const labels = fields(pod.metadata.labels);
  return (
    selector.length > 0 &&
    selector.every(([key, value]) => labels[key] === value)
  );
};

const dependencyFor = (
  namespace: string,
  name: string,
  service: Resource | undefined,
  ingresses: readonly Resource[],
  consumers: readonly Resource[]
): Resource | undefined =>
  ingresses.find(
    (ingress) =>
      !RETIRED_ROUTE_KEYS.has(ingress.key) &&
      ingress.namespace === namespace &&
      backends(ingress).some((backend) => backend.service === name)
  ) ??
  consumers.find(
    (item) =>
      item.namespace === namespace &&
      ((item.kind === "StatefulSet" && item.spec.serviceName === name) ||
        (item.kind === "EndpointSlice" &&
          fields(item.metadata.labels)["kubernetes.io/service-name"] === name &&
          item.endpoints.length > 0) ||
        (item.kind === "Pod" &&
          (service
            ? podMatches(item, service)
            : APP_LABELS.some(
                (key) => fields(item.metadata.labels)[key] === name
              ))))
  );

const auditRebuildPolicies = (
  desired: readonly Resource[]
): readonly PolicyFinding[] =>
  desired.flatMap((item): readonly PolicyFinding[] => {
    if (item.kind !== "NetworkPolicy") {
      return [];
    }
    const retiredIdentity = RETIRED_ROUTE_KEYS.has(item.key);
    const apps = [
      ...new Set(podSelectors(item).flatMap(retiredSelectorValues)),
    ];
    return retiredIdentity || apps.length > 0
      ? [
          {
            apps,
            key: item.key,
            scope:
              retiredIdentity &&
              selectsOnlyRetiredApps(fields(item.spec.podSelector))
                ? "standalone retired identity"
                : "shared/unverified",
          },
        ]
      : [];
  });

const nonServiceBackend = (
  ingress: Resource,
  desiredKeys: ReadonlySet<string>,
  detail: string
): RouteFinding | undefined => {
  if (terminating(ingress)) {
    return { detail, status: "pending_deletion" };
  }
  if (RETIRED_ROUTE_KEYS.has(ingress.key)) {
    return {
      detail,
      status: desiredKeys.has(ingress.key) ? "reused_identity" : "unknown",
    };
  }
  return undefined;
};

interface Inventory {
  readonly consumers: readonly Resource[];
  readonly desiredKeys: ReadonlySet<string>;
  readonly ingresses: readonly Resource[];
  readonly services: ReadonlyMap<string, Resource>;
}

const auditBackend = (
  ingress: Resource,
  { location, service: name }: Backend,
  { consumers, desiredKeys, ingresses, services }: Inventory
): RouteFinding | undefined => {
  const source = `${ingress.key} ${location}`;
  if (!name) {
    return nonServiceBackend(ingress, desiredKeys, `${source} -> no Service`);
  }
  const key = `Service/${ingress.namespace}/${name}`;
  const service = services.get(key);
  const retired = RETIRED_ROUTE_KEYS.has(ingress.key);
  const retiredService = RETIRED_ROUTE_KEYS.has(key);
  const detail = `${source} -> ${key}`;
  if (terminating(ingress) || terminating(service)) {
    return { detail, status: "pending_deletion" };
  }
  const missing: RouteFinding = {
    detail: `${detail} (${desiredKeys.has(key) ? "Service is rendered" : "Service is not rendered"}${retired && retiredService ? "; retired identities" : ""})`,
    status: "missing_backend",
  };
  if (!retired && !service) {
    return missing;
  }
  const dependency = retiredService
    ? dependencyFor(ingress.namespace, name, service, ingresses, consumers)
    : undefined;
  if (dependency) {
    return {
      detail: `${detail} (referenced by ${dependency.key}${service ? "" : "; exact Service is missing"})`,
      status: "still_live_dependency",
    };
  }
  if (
    (retired && desiredKeys.has(ingress.key)) ||
    (retiredService && (service || desiredKeys.has(key)))
  ) {
    return {
      detail: service ? detail : `${detail} (exact Service is missing)`,
      status: "reused_identity",
    };
  }
  if (!service) {
    return missing;
  }
  return retired ? { detail, status: "still_live_dependency" } : undefined;
};

const auditStandaloneService = (
  service: Resource,
  { consumers, ingresses }: Inventory
): RouteFinding => {
  if (terminating(service)) {
    return { detail: service.key, status: "pending_deletion" };
  }
  const dependency = dependencyFor(
    service.namespace,
    service.name,
    service,
    ingresses,
    consumers
  );
  return dependency
    ? {
        detail: `${service.key} (referenced by ${dependency.key})`,
        status: "still_live_dependency",
      }
    : { detail: service.key, status: "reused_identity" };
};

const auditRebuildRoutes = (
  desired: readonly Resource[],
  liveJson: string
): readonly RouteFinding[] => {
  const live = liveResources(liveJson);
  const desiredKeys = new Set(desired.map((item) => item.key));
  const services = new Map(
    live
      .filter((item) => item.kind === "Service")
      .map((item) => [item.key, item])
  );
  const liveIngresses = live.filter((item) => item.kind === "Ingress");
  const ingresses = [
    ...liveIngresses,
    ...desired.filter((item) => item.kind === "Ingress"),
  ];
  const consumers = [
    ...live.filter(
      (item) => item.kind !== "Ingress" && item.kind !== "Service"
    ),
    ...desired.filter((item) => item.kind === "StatefulSet"),
  ];
  const inventory = { consumers, desiredKeys, ingresses, services };
  const routes: RouteFinding[] = [];
  const seenServices = new Set<string>();
  const liveKeys = new Set(live.map((item) => item.key));

  for (const ingress of liveIngresses) {
    const references = backends(ingress);
    if (references.length === 0) {
      const finding = nonServiceBackend(
        ingress,
        desiredKeys,
        `${ingress.key}: no Service backend specified`
      );
      if (finding) {
        routes.push(finding);
      }
    }
    for (const backend of references) {
      const finding = auditBackend(ingress, backend, inventory);
      if (finding) {
        seenServices.add(`Service/${ingress.namespace}/${backend.service}`);
        routes.push(finding);
      }
    }
  }

  for (const service of services.values()) {
    if (!RETIRED_ROUTE_KEYS.has(service.key) || seenServices.has(service.key)) {
      continue;
    }
    routes.push(auditStandaloneService(service, inventory));
  }

  for (const item of desired) {
    if (
      RETIRED_ROUTE_KEYS.has(item.key) &&
      !liveKeys.has(item.key) &&
      (item.kind === "Ingress" ||
        (item.kind === "Service" && !seenServices.has(item.key)))
    ) {
      routes.push({
        detail: `${item.key} (rendered but not live)`,
        status: "reused_identity",
      });
    }
  }

  return routes;
};

export const prepareRebuildRouteAudit = (renderedYaml: string) => {
  const desired = renderedResources(renderedYaml);
  return {
    policies: auditRebuildPolicies(desired),
    routes: (liveJson: string) => auditRebuildRoutes(desired, liveJson),
  };
};

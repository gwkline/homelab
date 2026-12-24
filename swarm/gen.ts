import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Path } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

// Anchor outputs to this script's own folder so the generator writes
// swarm/tasks.json and swarm/.generated no matter where it runs from.
const HERE = import.meta.dirname;

interface Task {
  readonly deps: readonly string[];
  readonly done: string;
  readonly id: string;
  readonly owns: string;
  readonly tier: string;
  readonly title: string;
  readonly wave: number;
}

const T: Task[] = [];
const t = (
  id: string,
  tier: string,
  wave: number,
  title: string,
  owns: string,
  deps: string,
  done: string
) =>
  T.push({
    deps: deps ? deps.split(" ") : [],
    done,
    id,
    owns,
    tier,
    title,
    wave,
  });
const pad = (n: number) => String(n).padStart(2, "0");

// ───────── Wave 0: spine (lead model, mostly serial) ─────────
const SP = [
  [
    "Architecture doc: package list, allowed dependency directions, file naming, where each kind of code lives",
    "docs/console/architecture.md",
    "",
    "Every later task can find its target path from this doc alone",
  ],
  [
    "Decide and record the cutover: new app is built as apps/console, replaces apps/panel in the delivery wave, keeps the `panel` deploy name",
    "docs/console/cutover.md",
    "SP-01",
    "Gavin has confirmed or changed the plan in writing",
  ],
  [
    "Close the gate gaps: ban decodeUnknownSync/JSON.parse outside boundary helpers, count complexity in generator bodies, check raw values in CSS, ban numeric clamps on readings; add fixture files that must fail the gate",
    "scripts/ts-slop.mjs scripts/ts-slop-fixtures/**",
    "SP-01",
    "Each rule has a failing fixture and a passing fixture, run in CI",
  ],
  [
    "Package boundary gate: domain imports only effect; design never imports app code; web never imports server; clients never import each other",
    "scripts/boundaries.mjs",
    "SP-01",
    "A deliberate violation in a fixture fails CI",
  ],
  [
    "Task runner for workers: `scripts/task-check <task-id>` runs lint, format, typecheck and tests for the task's owned paths and fails if any file outside them changed",
    "scripts/task-check.mjs swarm/tasks.json",
    "SP-03 SP-04",
    "Running it on a branch that touches an unowned file exits non-zero",
  ],
  [
    "Self-hosted typefaces (one text, one mono) as woff2 in the design package, with font tokens and preload; no CDN",
    "packages/design/src/fonts/**",
    "SP-01",
    "Screenshots on the headless host and on macOS show the same faces",
  ],
  [
    "Token set v2: neutral ramp, one accent, status colours, type scale, 4px spacing, radius, elevation, motion, z-index, row heights and density; contrast test covers every text/background pair in both themes",
    "packages/design/src/tokens.css packages/design/tests/contrast.test.ts",
    "SP-06",
    "Contrast test fails if any pair drops under AA",
  ],
  [
    "Stream contracts in packages/api: `Live<A>` envelope (status, lastUpdatedAt, since) for small collections and `Change<A>` (snapshot, upsert, remove) for large ones, plus the client-side fold helper",
    "packages/api/src/live.ts packages/api/src/change.ts",
    "SP-01",
    "Property test: folding any change sequence equals the server's final state",
  ],
  [
    "Generic server `Feed`: watch -> fold -> broadcast with status, staleness and slow-client dropping, replacing the machines-specific code",
    "apps/console/server/src/feed/**",
    "SP-08",
    "Tests cover reconnect, permanent failure surfacing, and a slow subscriber not blocking others",
  ],
  [
    "Client data conventions: wrappers over UiRpc stream/query services with persistence, last-known data on failure, and a shared way to read status and age",
    "apps/console/web/src/data/**",
    "SP-08",
    "A page test shows cached data plus a stale banner when the transport is down",
  ],
  [
    "Generic Kubernetes watch: `watchKind(kind, schema)` registry so adding a resource kind is one file with its decoder and fixture",
    "packages/k8s/src/watch-kind.ts packages/k8s/src/registry.ts",
    "SP-09",
    "Nodes and pods are migrated onto it with all existing tests passing",
  ],
  [
    "Route and navigation registries: each page module exports its route, nav entry and page; the shell composes them from one index so workers never edit app.ts",
    "apps/console/web/src/registry/**",
    "SP-01",
    "Adding a page is: create its folder, add one line to the index",
  ],
  [
    "Icon decision and Icon primitive: one licensed open-source set, self-hosted as an SVG sprite",
    "packages/design/src/icon/**",
    "SP-07",
    "Licence recorded; icons inherit colour and size from tokens",
  ],
  [
    "App shell: grouped sidebar with icons, top bar with cluster status, data freshness, command-palette trigger and theme switch; phone, laptop and wide layouts",
    "apps/console/web/src/shell/**",
    "SP-12 SP-13",
    "Vision review passes at 390, 1280 and 1920 in both themes",
  ],
  [
    "Fixture world: a seeded, deterministic cluster model (5 machines, namespaces, real workload names, pods, volumes, events, believable metric series, log lines) with named scenarios: healthy, node-down, crashloop, disk-full, metrics-outage, api-denied",
    "packages/fixtures/src/**",
    "SP-01",
    "Same seed gives byte-identical output; every scenario is something the real APIs can produce",
  ],
  [
    "Fake HTTP servers for the Kubernetes API, VictoriaMetrics, Loki and GitHub that serve the fixture world, for dev and integration tests",
    "packages/fixtures/src/servers/**",
    "SP-15",
    "The console dev entry runs fully against them with no cluster",
  ],
  [
    "kind cluster seed manifests and a CI job that brings it up with the failure scenarios",
    "packages/fixtures/kind/** .github/workflows/ci.yaml",
    "SP-15",
    "CI job green; follows the existing panel-e2e job pattern",
  ],
  [
    "Playwright harness: boot the dev server on a named scenario, page helpers, screenshot matrix (2 themes x 3 widths), axe checks; `npm run shots`",
    "apps/console/e2e/harness/**",
    "SP-16 SP-06",
    "One command regenerates every screenshot deterministically",
  ],
  [
    "Page-test harness on Effect UI's testing module: mount any page with fake clients and a chosen scenario",
    "apps/console/web/test/harness/**",
    "SP-10 SP-15",
    "Machines page test runs in under a second without a browser",
  ],
  [
    "Telemetry package: Effect OpenTelemetry layer, JSON logs, metrics endpoint, span-naming convention; exports to the cluster's Loki and VictoriaMetrics",
    "packages/telemetry/** package-lock.json",
    "SP-01",
    "A request through the console server produces a trace with client spans",
  ],
  [
    "Auth policy: caller middleware on every mutating RPC, tailnet identity, origin checks; a test that fails if a mutating RPC is declared without it",
    "apps/console/server/src/auth/**",
    "SP-08",
    "Port of the existing panel auth tests passes",
  ],
  [
    "Console server assembly: config, health and readiness that reflect feed state, static serving of the built web app, graceful shutdown",
    "apps/console/server/src/server.ts apps/console/server/src/main.ts",
    "SP-09 SP-20 SP-21",
    "Readiness fails when a required feed is permanently down",
  ],
  [
    "Console image and manifests: Dockerfile, deploy/console/base fresh (Deployment, Service, ServiceAccount, read-only RBAC, NetworkPolicy to VictoriaMetrics and Loki, probes, tailnet ingress), namespaced pod-log Roles for agents and sandbox; list every manual apply",
    "apps/console/Dockerfile deploy/console/base/**",
    "SP-22 SP-02",
    "manifest-smoke and verify.sh green; no Secrets access; pod logs scope matches Gavin's decision",
  ],
  [
    "Performance budget tooling: bundle-size check, server memory soak, 10k-row table frame-rate benchmark, wired into CI",
    "apps/console/perf/**",
    "SP-18",
    "Budgets from the brief are written down and enforced",
  ],
  [
    "Verify every metric query against the live cluster (read-only) and write the catalogue: query, labels, what it returns, which page uses it",
    "docs/console/metrics.md",
    "SP-01",
    "Each query has a recorded real result, or is marked blocked with the exact refusal",
  ],
  [
    "Verify the Loki label scheme against the live cluster and write the log query catalogue",
    "docs/console/logs.md",
    "SP-01",
    "Same standard as the metrics catalogue",
  ],
  [
    "Formatting utilities: bytes, cores, percent, duration, age, relative and absolute time, counts; one place, property-tested",
    "packages/design/src/format/**",
    "SP-01",
    "Round-trip and boundary property tests pass",
  ],
  [
    "Error catalogue: every tagged error maps to a user-facing title, explanation and next action; a test fails on an unmapped error",
    "packages/api/src/errors/**",
    "SP-08",
    "No raw error message reaches the UI",
  ],
  [
    "Rebuild the Machines list and detail on the spine as the reference slice, to final quality on believable fixture data",
    "apps/console/web/src/machines/** apps/console/server/src/machines-*.ts packages/api/src/machines.ts",
    "SP-07 SP-09 SP-10 SP-12 SP-14 SP-18 SP-19 DS-14 DS-18 DS-22",
    "GATE: Gavin approves the screenshots and the code before any page task starts",
  ],
  [
    "Worker guide: how to add a domain schema, a Kubernetes kind, a feed, a primitive and a page, each as a file checklist pointing at the reference slice",
    "docs/console/worker-guide.md",
    "SP-29",
    "A worker given only this guide and a task line can finish the task",
  ],
] as const;
for (const [i, [title, owns, deps, done]] of SP.entries()) {
  t(`SP-${pad(i + 1)}`, "lead", 0, title, owns, deps, done);
}

// ───────── Wave 1: design system ─────────
t(
  "DS-00",
  "lead",
  1,
  "Gallery: a dev-only route that renders every primitive in every state, in both themes; it is what the vision reviewer screenshots",
  "apps/console/web/src/gallery/**",
  "SP-07 SP-12",
  "Each primitive task adds one gallery file and nothing else outside its folder"
);
const DS = [
  ["Button: variants, sizes, loading, disabled, with icon", "worker"],
  ["IconButton and Tooltip", "worker"],
  ["TextField and SearchField with clear and shortcut hint", "worker"],
  ["Select and Menu on the Effect UI kit's headless parts", "worker"],
  ["Checkbox and Switch", "worker"],
  ["Tabs with URL-synced selection", "worker"],
  [
    "StatusBadge and StatusDot with one status vocabulary (ok, warn, danger, info, neutral, unknown); never colour alone",
    "worker",
  ],
  [
    "Freshness indicator: live, reconnecting, stale since, denied, with ticking relative time",
    "worker",
  ],
  ["Panel, Card and SectionHeader", "worker"],
  ["PageHeader with breadcrumbs, status slot and actions slot", "worker"],
  ["KeyValueGrid for facts, multi-column, copyable values", "worker"],
  ["Meter: usage bar with thresholds and a number", "worker"],
  ["Sparkline with unavailable and no-data states", "worker"],
  [
    "TimeSeriesChart: axes, sensible time ticks, hover readout, multiple series, fixed or auto scale, text alternative, unavailable and no-data states",
    "lead",
  ],
  ["StackedAreaChart on the same axis system", "worker"],
  ["BarList for top-N rankings", "worker"],
  ["CapacityBar: segmented used/reserved/free", "worker"],
  [
    "DataTable core: typed columns, sort, virtualised rows, row links, numeric alignment, density",
    "lead",
  ],
  ["DataTable filter bar and faceted filters", "worker"],
  ["DataTable column visibility and ordering, remembered per table", "worker"],
  [
    "DataTable URL state codec: sort, filters, columns, selection in the query string",
    "worker",
  ],
  ["DataTable states: loading skeleton, empty, error, stale banner", "lead"],
  ["DataTable narrow layout: priority columns and card mode", "worker"],
  ["DataTable row selection and bulk-action bar", "worker"],
  ["Skeleton shapes for text, rows, charts", "worker"],
  ["EmptyState with a reason and one action", "worker"],
  ["InlineAlert and Banner for degraded data sources", "worker"],
  ["Toast notifications with a live region", "worker"],
  [
    "Dialog and ConfirmDialog; destructive confirm requires typing the name",
    "worker",
  ],
  ["Drawer for previewing a row without leaving the list", "worker"],
  [
    "CommandPalette: fuzzy search over a provided index, keyboard-first, recent items",
    "lead",
  ],
  ["Keyboard shortcut layer and help overlay", "worker"],
  [
    "LogViewer: virtualised, follow tail, wrap toggle, search highlight, ANSI colours, copy",
    "lead",
  ],
  ["CodeBlock and YAML viewer with copy", "worker"],
  ["Timeline and EventList", "worker"],
  ["TimeRangePicker with presets and URL state", "worker"],
  ["StatTile and SummaryStrip", "worker"],
  ["CopyButton and copyable inline value", "worker"],
  [
    "Topology primitives: node and edge layout with animated flow, pan and zoom, reduced-motion fallback",
    "lead",
  ],
  [
    "Theme: follow system preference, manual override, no flash on load",
    "worker",
  ],
  [
    "Accessibility utilities: focus ring, skip link, visually-hidden, roving tabindex helper",
    "worker",
  ],
] as const;
for (const [i, [title, tier]] of DS.entries()) {
  const id = `DS-${pad(i + 1)}`;
  const first = title.split(/[ :,]/u)[0]?.toLowerCase() ?? "";
  const slug =
    first === "datatable"
      ? `datatable/${
          title
            .split(" ")[1]
            ?.toLowerCase()
            .replaceAll(/[^a-z]/gu, "") ?? ""
        }`
      : first;
  // base.css is every DS task's shared append-only stylesheet: each
  // primitive adds its own classes at the end, never edits another's.
  // package.json carries each primitive's export-map line, and route.ts
  // is the gallery registry every task registers in with one import
  // and one child — both shared, both append-only, both listed as a
  // known clash like package-lock.json. The absorption map names the
  // seed file a task takes over — its old import path must keep
  // compiling through a re-export shim.
  const ABSORB: Readonly<Record<string, string>> = {
    "DS-07": "packages/design/src/status.ts",
    "DS-09": "packages/design/src/panel.ts",
    "DS-18": "packages/design/src/data-table.ts",
  };
  t(
    id,
    tier,
    1,
    title,
    `packages/design/src/${slug}/** packages/design/tests/${slug.replace("/", "-")}.test.ts apps/console/web/src/gallery/${slug.replace("/", "-")}.ts packages/design/src/base.css packages/design/package.json apps/console/web/src/gallery/route.ts ${ABSORB[id] ?? ""}`.trimEnd(),
    "DS-00",
    "Page tests for every state; gallery screenshots pass vision review in both themes"
  );
}

// ───────── Wave 2: domain schemas and clients (no UI dependency) ─────────
const KINDS = [
  ["namespace", "Namespace"],
  [
    "node",
    "Node: conditions, taints, capacity and allocatable, addresses, versions",
  ],
  ["pod", "Pod: containers, container states, resources, owner, QoS, node"],
  ["deployment", "Deployment"],
  ["statefulset", "StatefulSet"],
  ["daemonset", "DaemonSet"],
  ["replicaset", "ReplicaSet"],
  ["job", "Job"],
  ["cronjob", "CronJob"],
  ["service", "Service"],
  ["ingress", "Ingress, including Tailscale ingress details"],
  ["pvc", "PersistentVolumeClaim"],
  ["pv", "PersistentVolume and StorageClass"],
  ["event", "Event"],
  ["networkpolicy", "NetworkPolicy"],
] as const;
for (const [i, [k, label]] of KINDS.entries()) {
  t(
    `DM-${pad(i + 1)}`,
    "worker",
    2,
    `Domain schema: ${label}, with literal unions for every enumerated field`,
    `packages/domain/src/${k}.ts packages/domain/tests/${k}.test.ts`,
    "SP-01 SP-03",
    "Decodes real API samples captured read-only from the cluster; no stringly-typed states"
  );
  t(
    `CL-${pad(i + 1)}`,
    "worker",
    2,
    `Kubernetes kind: ${k} decoder, watch registration and fixture objects`,
    `packages/k8s/src/kinds/${k}.ts packages/k8s/tests/${k}.test.ts packages/fixtures/src/kinds/${k}.ts`,
    `DM-${pad(i + 1)} SP-11 SP-15`,
    "A bad object is skipped and logged; watch test covers add, modify, delete, resync"
  );
}
const DM2 = [
  [
    "quantity",
    "Kubernetes quantity grammar in full, as a Schema; replace the partial parser",
  ],
  [
    "workload",
    "Workload: the app-level aggregate over controllers and pods (health, version, replicas)",
  ],
  [
    "metrics",
    "Metric series, sample and reading (present, unavailable, no-data)",
  ],
  ["logline", "Log line and log query"],
  ["factory-run", "Factory run, run profile and run state machine"],
  ["factory-github", "Factory issue, pull request, labels, checks and marker"],
  [
    "knowledge",
    "Knowledge source, document, version, chunk, hit and ingest job",
  ],
  ["devtool", "Dev tool and its health"],
  ["deploy", "Deploy record: commit, images, outcome, duration"],
  ["caller", "Caller identity"],
  ["topology", "Topology graph: nodes, edges, traffic weights"],
] as const;
for (const [i, [k, label]] of DM2.entries()) {
  t(
    `DM-${pad(i + 16)}`,
    "worker",
    2,
    `Domain schema: ${label}`,
    `packages/domain/src/${k}.ts packages/domain/tests/${k}.test.ts`,
    "SP-01 SP-03",
    "Property tests for encode/decode round-trips"
  );
}
const CL2 = [
  [
    "Kubernetes actions: create Job, delete Job, suspend and resume CronJob, each with dry-run support",
    "packages/k8s/src/actions/** packages/k8s/tests/actions.test.ts",
    "SP-11",
  ],
  [
    "Kubernetes pod logs: follow stream with reconnect, container selection, since and tail options",
    "packages/k8s/src/logs.ts packages/k8s/tests/logs.test.ts",
    "SP-11",
  ],
  [
    "Kubernetes object as YAML, with managed fields and Secret data stripped",
    "packages/k8s/src/yaml.ts packages/k8s/tests/yaml.test.ts",
    "SP-11",
  ],
  [
    "VictoriaMetrics: multi-series range queries, label values, and a query builder that escapes every label value",
    "packages/victoriametrics/src/client/**",
    "SP-01",
  ],
  [
    "Metric queries: node CPU, memory, disk, filesystem, per the verified catalogue",
    "packages/victoriametrics/src/queries/node.ts",
    "SP-25",
  ],
  [
    "Metric queries: pod and container CPU, memory, restarts, throttling",
    "packages/victoriametrics/src/queries/pod.ts",
    "SP-25",
  ],
  [
    "Metric queries: volume capacity, usage and growth rate",
    "packages/victoriametrics/src/queries/storage.ts",
    "SP-25",
  ],
  [
    "Metric queries: network receive and transmit by pod, namespace and node",
    "packages/victoriametrics/src/queries/network.ts",
    "SP-25",
  ],
  [
    "Loki client: range query, live tail, labels; a LogQL builder that escapes inputs",
    "packages/loki/** package-lock.json",
    "SP-26",
  ],
  [
    "GitHub client base: auth, ETag caching, rate-limit handling, retry with backoff (port of the collector's client, tests ported first)",
    "packages/github/src/client/**",
    "SP-01",
  ],
  [
    "GitHub endpoints: issues, labels and comments",
    "packages/github/src/issues.ts",
    "CL-25",
  ],
  [
    "GitHub endpoints: pull requests, reviews, checks and merge",
    "packages/github/src/pulls.ts",
    "CL-25",
  ],
  [
    "GitHub endpoints: workflow runs and container packages",
    "packages/github/src/actions.ts packages/github/src/packages.ts packages/github/src/client/tests/actions.test.ts packages/github/src/client/tests/packages.test.ts",
    "CL-25",
  ],
  [
    "Postgres layer on effect/sql with config, pooling and transaction helpers",
    "packages/pg/src/**",
    "SP-01",
  ],
  [
    "Knowledge API client (port of panel/server/knowledge.ts; Schema replaces hand parsing; tests ported first)",
    "packages/knowledge-client/** package-lock.json",
    "DM-22",
  ],
  [
    "Dev tools catalogue and health evaluation (port of panel/server/devtools.ts; tests ported first)",
    "packages/devtools/** package-lock.json",
    "DM-23",
  ],
  [
    "Config package: one typed Config definition per app, with a test that every variable is documented",
    "packages/config/src/**",
    "SP-01",
  ],
  [
    "Process service: run git, kubectl and gh as child processes with typed results, timeouts and no secrets in argv",
    "packages/process/src/**",
    "SP-01",
  ],
] as const;
for (const [i, [title, owns, deps]] of CL2.entries()) {
  t(
    `CL-${pad(i + 16)}`,
    "worker",
    2,
    title,
    owns,
    `${deps} SP-03`,
    "Live layer tested against a fake server; test layer provided; typed errors with distinct kinds"
  );
}

// ───────── Wave 3: console server feeds and RPC contracts ─────────
const SV = [
  ["namespaces", "Namespaces with pod and workload counts", "CL-01"],
  [
    "workloads",
    "Workloads: controllers aggregated into apps with health and version",
    "CL-04 CL-05 CL-06 DM-17",
  ],
  [
    "pods",
    "Pods as a delta stream, filterable by namespace, node and owner",
    "CL-03",
  ],
  [
    "pod-detail",
    "One pod: containers, states, resources, events, owner chain",
    "CL-03 CL-14",
  ],
  [
    "pod-logs",
    "Pod log stream with backpressure and cancellation on unsubscribe",
    "CL-17",
  ],
  ["jobs", "Jobs and their pods", "CL-08"],
  ["cronjobs", "CronJobs with last and next run", "CL-09"],
  [
    "cron-actions",
    "Suspend, resume and delete actions, caller required, audited in logs",
    "CL-16 SP-21",
  ],
  ["services", "Services and ingresses with their backing pods", "CL-10 CL-11"],
  ["events", "Cluster events as a delta stream with rate limiting", "CL-14"],
  [
    "storage",
    "Volumes joined with usage and growth; which fills first",
    "CL-12 CL-13 CL-22",
  ],
  ["network", "Traffic by namespace, workload and node", "CL-23"],
  [
    "overview",
    "Cluster summary: readiness, capacity in use, attention list, recent activity",
    "CL-02 CL-03 CL-20",
  ],
  [
    "topology",
    "Topology graph of machines, workloads and traffic for the centrepiece",
    "DM-26 CL-23",
  ],
  [
    "usage",
    "Per-machine and per-pod usage readings with independent presence",
    "CL-20 CL-21",
  ],
  ["object-yaml", "Any object's YAML on demand", "CL-18"],
  [
    "factory-runs",
    "Factory runs list and detail from the GitHub ledger and cluster Jobs",
    "DM-20 DM-21 CL-26 CL-27",
  ],
  [
    "factory-actions",
    "Factory actions: dispatch, cancel, retry, review, ready, merge; caller required",
    "SV-17 SP-21",
  ],
  [
    "factory-stats",
    "Factory weekly stats and rollups (port of panel/server/stats.ts; tests ported first)",
    "CL-27",
  ],
  [
    "factory-http",
    "Factory HttpApi surface that keeps producing the OpenAPI document executor consumes",
    "SV-17 SV-18",
  ],
  [
    "knowledge",
    "Knowledge proxy: sources, search, documents, ingest queue",
    "CL-30",
  ],
  ["devtools", "Dev tools with health", "CL-31"],
  [
    "deploys",
    "Deploy history from the deployer's records and workflow runs",
    "DM-24 CL-28",
  ],
  ["logs", "Log search and live tail across workloads", "CL-24"],
  [
    "search",
    "Search index for the command palette: machines, workloads, pods, pages, actions",
    "SV-02 SV-03",
  ],
  [
    "system-status",
    "Health of every data source the console depends on",
    "SP-09",
  ],
] as const;
for (const [i, [k, label, deps]] of SV.entries()) {
  t(
    `SV-${pad(i + 1)}`,
    "worker",
    3,
    `Feed and RPC: ${label}`,
    `packages/api/src/${k}.ts apps/console/server/src/feeds/${k}/** apps/console/server/src/server.ts`,
    `${deps} SP-09 SP-28 SP-30`,
    "Contract uses Live or Change envelopes; tests cover degraded sources; no number invented when a reading is missing"
  );
}

// ───────── Wave 4: console pages ─────────
const PG = [
  [
    "overview/summary",
    "Overview: summary strip and capacity tiles",
    "SV-13 DS-37",
    "worker",
  ],
  [
    "overview/topology",
    "Overview: live topology centrepiece, true to cluster state, problems visible at a glance",
    "SV-14 DS-39",
    "lead",
  ],
  [
    "overview/attention",
    "Overview: what needs attention, ranked, each linking to its detail",
    "SV-13 DS-27",
    "worker",
  ],
  [
    "overview/activity",
    "Overview: recent activity (deploys, factory runs, events)",
    "SV-13 DS-35",
    "worker",
  ],
  [
    "overview/usage",
    "Overview: cluster CPU, memory, disk and network charts",
    "SV-15 DS-14",
    "worker",
  ],
  ["kubernetes/namespaces", "Namespaces list", "SV-01", "worker"],
  [
    "kubernetes/namespace",
    "Namespace detail: workloads, pods, policies, usage",
    "SV-01 SV-03",
    "worker",
  ],
  [
    "kubernetes/deployments",
    "Deployments list and detail with rollout state",
    "SV-02",
    "worker",
  ],
  [
    "kubernetes/statefulsets",
    "StatefulSets list and detail",
    "SV-02",
    "worker",
  ],
  ["kubernetes/daemonsets", "DaemonSets list and detail", "SV-02", "worker"],
  ["kubernetes/pods", "Pods list at ten-thousand-row scale", "SV-03", "worker"],
  [
    "kubernetes/pod",
    "Pod detail: containers, states, resources, events, usage charts",
    "SV-04 SV-15",
    "worker",
  ],
  [
    "kubernetes/pod-logs",
    "Pod logs tab with follow, search and container switch",
    "SV-05 DS-33",
    "worker",
  ],
  [
    "kubernetes/jobs",
    "Jobs list and detail, with delete",
    "SV-06 SV-08",
    "worker",
  ],
  [
    "kubernetes/cronjobs",
    "CronJobs list and detail, with suspend and resume",
    "SV-07 SV-08",
    "worker",
  ],
  ["kubernetes/services", "Services list and detail", "SV-09", "worker"],
  [
    "kubernetes/ingresses",
    "Ingresses and tailnet endpoints",
    "SV-09",
    "worker",
  ],
  ["kubernetes/events", "Events list, live, filterable", "SV-10", "worker"],
  [
    "kubernetes/policies",
    "Network policies list and detail",
    "CL-15",
    "worker",
  ],
  [
    "kubernetes/yaml",
    "Object YAML drawer available from every detail page",
    "SV-16 DS-34 DS-30",
    "worker",
  ],
  [
    "workloads/list",
    "Workloads list: the apps I think in, with health, version, last deploy, usage",
    "SV-02 SV-15 SV-23",
    "worker",
  ],
  [
    "workloads/detail",
    "Workload detail: health, pods, usage, logs, deploy history, links",
    "SV-02 SV-05 SV-23",
    "worker",
  ],
  [
    "storage/overview",
    "Storage overview: capacity, growth, which volume fills first",
    "SV-11 DS-17",
    "worker",
  ],
  ["storage/volumes", "Volumes list", "SV-11", "worker"],
  [
    "storage/volume",
    "Volume detail with usage history and forecast",
    "SV-11 DS-14",
    "worker",
  ],
  [
    "network/overview",
    "Network overview: traffic by namespace and workload",
    "SV-12 DS-15 DS-16",
    "worker",
  ],
  [
    "network/endpoints",
    "Tailnet ingresses and what they expose",
    "SV-09",
    "worker",
  ],
  [
    "network/egress",
    "Egress view against the documented egress policy",
    "SV-12",
    "worker",
  ],
  ["network/workload", "Per-workload traffic detail", "SV-12 DS-14", "worker"],
  ["factory/runs", "Factory runs list", "SV-17", "worker"],
  [
    "factory/run",
    "Factory run detail: timeline, logs, PR, checks, actions",
    "SV-17 SV-18 DS-35",
    "worker",
  ],
  [
    "factory/dispatch",
    "Dispatch a run: validated form, profiles, confirmation",
    "SV-18",
    "worker",
  ],
  [
    "factory/review",
    "Review queue with review, ready and merge actions",
    "SV-18",
    "worker",
  ],
  [
    "factory/pulls",
    "Factory pull requests and their check state",
    "SV-17",
    "worker",
  ],
  ["factory/issues", "Factory issues and admission state", "SV-17", "worker"],
  ["factory/stats", "Factory stats and weekly rollup", "SV-19 DS-14", "worker"],
  [
    "factory/schedules",
    "Schedules with suspend and resume",
    "SV-07 SV-08",
    "worker",
  ],
  [
    "factory/health",
    "Factory health: collector, orchestrator, reviewer, medic, sweeper",
    "SV-17 SV-07",
    "worker",
  ],
  ["knowledge/sources", "Knowledge sources list and detail", "SV-21", "worker"],
  [
    "knowledge/search",
    "Knowledge search explorer with cited results",
    "SV-21",
    "worker",
  ],
  [
    "knowledge/document",
    "Knowledge document view with chunks and anchors",
    "SV-21 DS-34",
    "worker",
  ],
  ["knowledge/ingest", "Ingest queue and failures", "SV-21", "worker"],
  ["deploys/list", "Deploys list", "SV-23", "worker"],
  [
    "deploys/detail",
    "Deploy detail: commit, images, rollout outcome",
    "SV-23",
    "worker",
  ],
  [
    "logs/search",
    "Logs: search with live tail, time range and label filters",
    "SV-24 DS-33 DS-36",
    "worker",
  ],
  ["devtools/list", "Dev tools with health and links", "SV-22", "worker"],
  [
    "system/status",
    "System status: every data source, its state and age",
    "SV-26",
    "worker",
  ],
  [
    "system/settings",
    "Settings: theme, density, shortcuts, version",
    "DS-40 DS-32",
    "worker",
  ],
  [
    "system/errors",
    "Not-found, error boundary and offline pages",
    "DS-26 DS-27",
    "worker",
  ],
  [
    "system/palette",
    "Command palette wired to the search index and page actions",
    "SV-25 DS-31",
    "worker",
  ],
] as const;
for (const [i, [k, label, deps, tier]] of PG.entries()) {
  t(
    `PG-${pad(i + 1)}`,
    tier,
    4,
    `Page: ${label}`,
    `apps/console/web/src/pages/${k}/** apps/console/e2e/${k.replace("/", "-")}.spec.ts`,
    `${deps} SP-29 SP-30`,
    "Built only from design primitives; loading, empty, error, stale and denied states; page tests, e2e and screenshots in both themes at three widths; vision review passes"
  );
}

// ───────── Wave 5: ports (independent of the console UI) ─────────
const port = (
  prefix: string,
  wave: number,
  rows: readonly (readonly [string, string, string, string?])[]
) => {
  for (const [i, [title, owns, deps, tier]] of rows.entries()) {
    t(
      `${prefix}-${pad(i + 1)}`,
      tier || "worker",
      wave,
      title,
      owns,
      deps ? `${deps} SP-01 SP-03` : "SP-01 SP-03",
      "Existing tests ported first and passing against the new code; where none existed, characterisation tests written against the old code first"
    );
  }
};
port("PN", 5, [
  [
    "Characterise panel auth: port auth.test.ts against the new server",
    "apps/console/tests/parity/auth.test.ts",
    "SP-21",
  ],
  [
    "Characterise panel state, cluster and jobs routes: port the relevant parts of panel.test.ts",
    "apps/console/tests/parity/state.test.ts",
    "SV-06",
  ],
  [
    "Characterise panel factory routes: port the factory parts of panel.test.ts",
    "apps/console/tests/parity/factory.test.ts",
    "SV-18",
  ],
  [
    "Characterise the factory MCP/OpenAPI surface: port factory-mcp.test.ts",
    "apps/console/tests/parity/factory-mcp.test.ts",
    "SV-20",
  ],
  [
    "Characterise cron patch and job delete: port those tests",
    "apps/console/tests/parity/actions.test.ts",
    "SV-08",
  ],
  [
    "Cron schedule validation as a Schema with property tests (port of cron.ts)",
    "packages/domain/src/cron.ts packages/domain/tests/cron.test.ts",
    "",
  ],
  [
    "Job view model (port of jobs.ts) into domain views",
    "packages/domain/src/job-view.ts packages/domain/tests/job-view.test.ts",
    "DM-08",
  ],
  [
    "Upstream timeout and error mapping (port of upstream.ts) as typed errors",
    "packages/api/src/upstream.ts",
    "SP-28",
  ],
  [
    "Move the assertions from scripts/panel-e2e-smoke.sh into the new e2e suite",
    "apps/console/e2e/parity/**",
    "SP-18",
  ],
  [
    "Update docs/panel-e2e.md and the README panel section",
    "docs/panel-e2e.md",
    "PN-09",
  ],
]);
port("KN", 5, [
  [
    "Knowledge migrations and statement builders on effect/sql with identical SQL (schema.ts)",
    "apps/knowledge/src/schema/**",
    "CL-29",
  ],
  [
    "Git plumbing service for knowledge: clone, fetch, diff, cat-file through the process service",
    "apps/knowledge/src/git/plumbing.ts apps/knowledge/tests/plumbing.test.ts",
    "CL-33",
  ],
  [
    "Git source: incremental sync and change detection (git-source.ts, part 1)",
    "apps/knowledge/src/git/sync.ts apps/knowledge/tests/git/sync.test.ts",
    "KN-02",
  ],
  [
    "Git source: document versioning and rename handling (git-source.ts, part 2)",
    "apps/knowledge/src/git/versions.ts apps/knowledge/tests/git/versions.test.ts",
    "KN-03",
  ],
  [
    "Deterministic chunking and anchors (chunk.ts)",
    "apps/knowledge/src/chunk/**",
    "",
  ],
  [
    "Embedding providers (embedder.ts, part 1)",
    "apps/knowledge/src/embed/providers.ts apps/knowledge/tests/providers.test.ts",
    "",
  ],
  [
    "Batched, retrying embedding engine (embedder.ts, part 2)",
    "apps/knowledge/src/embed/engine.ts apps/knowledge/tests/engine.test.ts",
    "KN-06",
  ],
  [
    "processDocumentVersion pipeline (ingest.ts)",
    "apps/knowledge/src/ingest/** apps/knowledge/tests/ingest/pipeline.test.ts",
    "KN-05 KN-07",
  ],
  [
    "BM25 channel (bm25.ts)",
    "apps/knowledge/src/search/bm25.ts apps/knowledge/tests/search/bm25.test.ts",
    "CL-29",
  ],
  [
    "Vector channel (pgvector.ts)",
    "apps/knowledge/src/search/pgvector.ts apps/knowledge/tests/search/pgvector.test.ts",
    "CL-29",
  ],
  [
    "Reciprocal rank fusion (fusion.ts) with property tests",
    "apps/knowledge/src/search/fusion.ts",
    "",
  ],
  [
    "Typed store errors and shared HTTP auth replacing http.ts, log.ts and store-errors.ts",
    "apps/knowledge/src/shared/**",
    "",
  ],
  [
    "Ingest contract and config as Schemas",
    "apps/knowledge/server/ingest/contract.ts apps/knowledge/server/ingest/config.ts",
    "",
  ],
  [
    "Ingest queue",
    "apps/knowledge/server/ingest/queue.ts apps/knowledge/tests/ingest/queue.test.ts",
    "KN-13",
  ],
  [
    "Ingest store interface and in-memory store",
    "apps/knowledge/server/ingest/store.ts apps/knowledge/server/ingest/memory-store.ts apps/knowledge/tests/ingest/store.test.ts",
    "KN-13",
  ],
  [
    "Ingest Postgres store",
    "apps/knowledge/server/ingest/pg-store.ts apps/knowledge/tests/ingest/pg-store.test.ts",
    "KN-15 KN-01",
  ],
  [
    "Ingest worker and pipeline worker",
    "apps/knowledge/server/ingest/worker.ts apps/knowledge/server/ingest/pipeline-worker.ts apps/knowledge/tests/ingest/worker.test.ts",
    "KN-14 KN-08",
  ],
  [
    "Git sync, fetch, source URL handling and knowledge sink",
    "apps/knowledge/server/ingest/git-sync.ts apps/knowledge/server/ingest/git-fetch.ts apps/knowledge/server/ingest/source-url.ts apps/knowledge/server/ingest/knowledge-sink.ts apps/knowledge/tests/ingest/git-sync.test.ts",
    "KN-04",
  ],
  [
    "Ingest HttpApi app and entrypoint",
    "apps/knowledge/server/ingest/app.ts apps/knowledge/server/ingest.ts",
    "KN-17 KN-18",
  ],
  [
    "Retrieval contract and config as Schemas",
    "apps/knowledge/server/retrieval/contract.ts apps/knowledge/server/retrieval/config.ts",
    "",
  ],
  [
    "Retrieval stores: interface, in-memory, Postgres",
    "apps/knowledge/server/retrieval/store.ts apps/knowledge/server/retrieval/memory-store.ts apps/knowledge/server/retrieval/pg-store.ts apps/knowledge/tests/retrieval/store.test.ts",
    "KN-20 KN-09 KN-10",
  ],
  [
    "Retrieval ranking and metrics",
    "apps/knowledge/server/retrieval/rank.ts apps/knowledge/server/retrieval/metrics.ts apps/knowledge/tests/retrieval/rank.test.ts",
    "KN-11",
  ],
  [
    "Retrieval HttpApi app and entrypoint",
    "apps/knowledge/server/retrieval/app.ts apps/knowledge/server/retrieval.ts apps/knowledge/tests/retrieval/app.test.ts",
    "KN-21 KN-22",
  ],
  [
    "Evaluation harness with the same thresholds as CI gates",
    "apps/knowledge/eval/**",
    "KN-23",
  ],
  [
    "Live-Postgres integration suite on the new stack",
    "apps/knowledge/tests/integration/**",
    "KN-19 KN-23",
  ],
  [
    "Knowledge Dockerfile: two bundles, one image",
    "apps/knowledge/Dockerfile",
    "KN-19 KN-23",
  ],
  [
    "Embedder: OpenAI-compatible HttpApi surface (app.ts)",
    "apps/knowledge-embedder/src/app.ts apps/knowledge-embedder/server.ts",
    "",
  ],
  [
    "Embedder: transformers pipeline as a scoped service with the same model pin (embed.ts)",
    "apps/knowledge-embedder/src/embed.ts",
    "",
  ],
  [
    "Embedder Dockerfile and smoke test",
    "apps/knowledge-embedder/Dockerfile apps/knowledge-embedder/tests/**",
    "KN-27 KN-28",
  ],
]);
port("FA", 5, [
  [
    "Characterisation runner: execute the existing factory .test.sh scenarios against any implementation, old or new",
    "apps/factory/parity/**",
    "",
    "lead",
  ],
  [
    "Factory core: labels, markers, check classification, verify_for and protected paths, byte-identical strings (lib/factory.sh)",
    "packages/factory-core/** package-lock.json",
    "FA-01",
    "lead",
  ],
  [
    "Factory GitHub operations on the GitHub client, with the same token narrowing",
    "packages/factory-core/github/** package-lock.json",
    "FA-02 CL-26 CL-27",
  ],
  [
    "Collector config as Config and Schema",
    "apps/factory/collector/config.ts",
    "",
  ],
  [
    "Collector run loop: admission, polling, retry and backoff",
    "apps/factory/collector/run-collector.ts",
    "FA-03 FA-04",
  ],
  [
    "GitHub App token service with cache",
    "apps/factory/github-app/token-service.ts",
    "",
  ],
  ["GitHub App mint CLI", "apps/factory/github-app/mint.ts", "FA-06"],
  [
    "Run marker comment template, exact (marker.sh)",
    "apps/factory/orchestrator/marker.ts",
    "FA-02",
  ],
  [
    "Worker Job manifest builder from a RunProfile Schema (worker-job.jq)",
    "apps/factory/orchestrator/worker-job.ts apps/factory/orchestrator/tests/worker-job.test.ts",
    "DM-20 CL-16",
  ],
  [
    "Knowledge context for briefs, fail-open (knowledge-context.sh)",
    "apps/factory/orchestrator/knowledge-context.ts",
    "CL-30",
  ],
  [
    "Reclaimer: requeue and park failed issues (run-reclaimer.sh)",
    "apps/factory/orchestrator/reclaimer.ts",
    "FA-03",
  ],
  [
    "Orchestrator tick, part 1: reclaim and claim",
    "apps/factory/orchestrator/claim.ts",
    "FA-03 FA-11",
    "lead",
  ],
  [
    "Orchestrator tick, part 2: spawn the worker Job and watch it",
    "apps/factory/orchestrator/spawn.ts",
    "FA-09 FA-12",
    "lead",
  ],
  [
    "Orchestrator tick, part 3: collect the patch from logs, enforce protected paths, publish the draft PR",
    "apps/factory/orchestrator/publish.ts",
    "FA-13 FA-08",
    "lead",
  ],
  [
    "Orchestrator entrypoint composing the tick, with the same exit codes",
    "apps/factory/orchestrator/main.ts",
    "FA-14",
    "lead",
  ],
  [
    "Reviewer: verdict comments and auto-merge (run-reviewer.sh)",
    "apps/factory/reviewer/reviewer.ts",
    "FA-03",
    "lead",
  ],
  [
    "Sweeper for stalled PRs (run-sweeper.sh)",
    "apps/factory/reviewer/sweeper.ts",
    "FA-03",
  ],
  [
    "Medic library and run (medic-lib.sh, run-medic.sh)",
    "apps/factory/medic/**",
    "FA-03",
  ],
  [
    "Brief contract as one Schema that generates brief.schema.json",
    "apps/factory/worker/brief.ts",
    "",
  ],
  [
    "Worker prepare step (prepare.sh)",
    "apps/factory/worker/prepare.ts",
    "FA-19",
  ],
  [
    "Worker entrypoint: clone isolation and exit codes; stays a thin shell wrapper only where the agent CLIs require it",
    "apps/factory/worker/entrypoint.ts",
    "FA-20",
    "lead",
  ],
  [
    "Security sweep entrypoint (security/entrypoint.sh)",
    "apps/factory/security/entrypoint.ts",
    "CL-33",
  ],
  [
    "Factory smoke tests and image Dockerfiles updated for the new entrypoints",
    "apps/factory/**/Dockerfile apps/factory/**/smoke-test.*",
    "FA-15 FA-16 FA-21",
  ],
  [
    "Factory CronJob and Job manifest command edits, minimal, with manual applies listed",
    "deploy/factory/base/**",
    "FA-23",
  ],
]);
port("OP", 5, [
  [
    "Skills sync service (skills-lib.sh); token never in argv or env",
    "tools/skills/**",
    "CL-33",
  ],
  ["Git auth plumbing (workspace-lib.sh)", "tools/workspace/**", "CL-33"],
  [
    "Resource guard (work_resource_guard.py): port only if process-group teardown is provably identical, else leave with the reason",
    "tools/resource-guard/**",
    "CL-33",
    "lead",
  ],
  [
    "Build shims and their installer (work-build-shim.py, install_work_build_shims.py)",
    "tools/build-shims/**",
    "OP-03",
  ],
  [
    "t3code workspace init (init-workspace.sh): port where SQLite and rsync behaviour is provable",
    "tools/t3code/init-workspace.ts",
    "OP-02",
  ],
  [
    "t3code agent state (agent-state.sh)",
    "tools/t3code/agent-state.ts tools/t3code/tests/agent-state.test.ts",
    "",
  ],
  [
    "Docker port client TCP relay (docker-port-client.py)",
    "tools/t3code/docker-port-client.ts",
    "",
  ],
  [
    "systemd-inhibit stub and opencode auth helper",
    "tools/t3code/inhibit-stub.ts tools/t3code/opencode-auth.ts",
    "",
  ],
  ["Hermes entrypoint and skills-sync check", "tools/hermes/**", "OP-01"],
  [
    "Personal skills installer (install-personal-skills.sh), proven by the existing fixture check",
    "tools/personal-skills/**",
    "OP-01",
  ],
  ["Egress smoke test (egress-smoke.mjs)", "tools/egress-smoke/**", ""],
  [
    "One-off Job creator (new-job.sh) on the manifest builder",
    "tools/new-job/**",
    "CL-16",
  ],
  [
    "GHCR retention (ghcr-retention.sh) on the GitHub client",
    "tools/ghcr-retention/**",
    "CL-28",
  ],
  [
    "Deployer library: green-commit selection and image pinning (lib.sh); deploy.test.sh ported first",
    "deploy/deployer/src/lib.ts",
    "CL-33 CL-28",
    "lead",
  ],
  [
    "Deployer run: admission dry-run, server-side apply, rollout wait (deploy.sh)",
    "deploy/deployer/src/deploy.ts",
    "OP-14",
    "lead",
  ],
  [
    "Image policy post-renderer and hardening (post-renderer.py, harden.py)",
    "deploy/image-policy/src/**",
    "",
  ],
  [
    "work-docker-vm install and runtime: port only with identical behaviour on every path, else leave with the reason",
    "deploy/work-docker-vm/src/**",
    "",
    "lead",
  ],
  [
    "work-t3code storage migration (migrate-storage.py): same rule",
    "deploy/work-t3code/src/**",
    "",
  ],
  [
    "verify.sh: add the TypeScript gates beside the existing checks",
    "scripts/verify.sh",
    "SP-03 SP-04",
  ],
  [
    "Image Dockerfiles for every tool that moved from shell or Python to Node, digest-pinned",
    "images/**",
    "OP-01 OP-09 OP-15",
  ],
]);

// ───────── Wave 6: cross-cutting quality ─────────
const QA = [
  [
    "End-to-end flow: find a failing pod from Overview and read its logs",
    "apps/console/e2e/flows/failing-pod.spec.ts",
    "PG-03 PG-13",
  ],
  [
    "End-to-end flow: dispatch a factory run and follow it to a PR",
    "apps/console/e2e/flows/factory-run.spec.ts",
    "PG-31 PG-32",
  ],
  [
    "End-to-end flow: suspend and resume a schedule, with confirmation and audit",
    "apps/console/e2e/flows/schedule.spec.ts",
    "PG-37",
  ],
  [
    "End-to-end flow: find the volume that fills first and its owner",
    "apps/console/e2e/flows/storage.spec.ts",
    "PG-23",
  ],
  [
    "End-to-end flow: keyboard only, from command palette to a pod's logs",
    "apps/console/e2e/flows/keyboard.spec.ts",
    "PG-50",
  ],
  [
    "Scenario sweep: every page under node-down",
    "apps/console/e2e/scenarios/node-down.spec.ts",
    "PG-50",
  ],
  [
    "Scenario sweep: every page under metrics-outage",
    "apps/console/e2e/scenarios/metrics-outage.spec.ts",
    "PG-50",
  ],
  [
    "Scenario sweep: every page under api-denied",
    "apps/console/e2e/scenarios/api-denied.spec.ts",
    "PG-50",
  ],
  [
    "Scenario sweep: every page under disk-full and crashloop",
    "apps/console/e2e/scenarios/failures.spec.ts",
    "PG-50",
  ],
  [
    "Reconnect and offline: kill the server mid-session, verify cached render, stale banner and recovery",
    "apps/console/e2e/resilience/reconnect.spec.ts",
    "PG-50",
  ],
  [
    "Accessibility sweep with axe on every page and state, plus a manual screen-reader script",
    "apps/console/e2e/a11y/**",
    "PG-50",
  ],
  [
    "Performance: bundle budget, cold and warm load, 10k-row scroll, memory soak; numbers recorded",
    "apps/console/perf/results.md",
    "SP-24 PG-11",
  ],
  [
    "Security tests: viewer role cannot read Secrets, every mutating RPC refuses an anonymous caller, cross-site requests refused",
    "apps/console/tests/security/**",
    "SP-23 SV-18",
  ],
  [
    "Integration suite against the kind cluster for every Kubernetes kind and action",
    "packages/k8s/tests/kind/**",
    "SP-17 CL-16",
  ],
  [
    "Flake hunt: run the full suite fifty times, fix or quarantine with a reason",
    "docs/console/flakes.md",
    "QA-11",
  ],
  [
    "Dead code and unused dependency sweep across all workspaces",
    "knip.json",
    "QA-12",
  ],
] as const;
for (const [i, [title, owns, deps]] of QA.entries()) {
  t(`QA-${pad(i + 1)}`, "worker", 6, title, owns, deps, "Green in CI");
}

// ───────── Wave 7: independent review and design hill-climb ─────────
const RV = [
  ["Code review: domain and api packages", "review"],
  ["Code review: Kubernetes client and feeds", "review"],
  ["Code review: metrics, logs and GitHub clients", "review"],
  ["Code review: console server, auth and telemetry", "review"],
  ["Code review: design system", "review"],
  ["Code review: console pages, sampled across areas", "review"],
  ["Code review: knowledge and embedder", "review"],
  [
    "Code review: factory, with attention to admission, merge and credential boundaries",
    "review",
  ],
  ["Code review: deployer and ops tools", "review"],
  [
    "Security review of the whole diff against the README security model",
    "review",
  ],
  ["Design review: shell, Overview and Machines", "vision"],
  ["Design review: Kubernetes pages", "vision"],
  ["Design review: Workloads, Storage and Network", "vision"],
  ["Design review: Factory, Knowledge, Deploys and Logs", "vision"],
  ["Design review: every degraded, empty and error state", "vision"],
  [
    "Consistency audit across all pages: spacing, type, status words, table behaviour, microcopy",
    "vision",
  ],
  [
    "Motion review: every transition has a purpose, a duration token and a reduced-motion path",
    "vision",
  ],
] as const;
for (const [i, [title, tier]] of RV.entries()) {
  t(
    `RV-${pad(i + 1)}`,
    tier,
    7,
    title,
    "(read-only)",
    "QA-16",
    tier === "vision"
      ? "Ranked findings from screenshots; repeat until two consecutive rounds find nothing substantive"
      : "Reviewer did not write the code and was not told it is good; each finding verified before it is fixed"
  );
}

// ───────── Wave 8: delivery ─────────
const DL = [
  [
    "Cutover: remove apps/panel, React, Hono, deploy/panel/** and the panel image; deploy/console is already live by then — rewrite every panel reference the cutover doc lists",
    "apps/panel/** deploy/panel/** package.json",
    "RV-10 RV-16",
  ],
  [
    "Reconcile the inventory: every in-scope file is ported, deleted with a reason, or left with a reason",
    "docs/effect-v4-inventory.md",
    "DL-01",
  ],
  [
    "Update README, AGENTS.md, CONTRIBUTING.md and runbooks; re-verify the security model and its date",
    "README.md AGENTS.md CONTRIBUTING.md docs/**",
    "DL-01",
  ],
  [
    "ADR for the Effect rebuild and the console architecture",
    "docs/adr/adr-009-effect-console.md",
    "DL-01",
  ],
  [
    "Final verification on a clean clone: all gates, all suites, images build, kind e2e",
    "(none)",
    "DL-02 DL-03",
  ],
  [
    "PR description: architecture, decisions, screenshot gallery, test and performance evidence, manual applies, honest gaps",
    "(PR body)",
    "DL-05",
  ],
] as const;
for (const [i, [title, owns, deps]] of DL.entries()) {
  t(
    `DL-${pad(i + 1)}`,
    "lead",
    8,
    title,
    owns,
    deps,
    "Gavin can review the PR from the description alone"
  );
}

// ───────── validate and emit ─────────
class TaskGenerationError extends Data.TaggedError("TaskGenerationError")<{
  readonly message: string;
}> {}

const validateTasks = Effect.gen(function* validateTaskGraph() {
  const dependencies = new Map(T.map((task) => [task.id, task.deps]));
  if (dependencies.size !== T.length) {
    return yield* new TaskGenerationError({ message: "duplicate ids" });
  }
  const missing = T.flatMap((x) =>
    x.deps.filter((d) => !dependencies.has(d)).map((d) => `${x.id} -> ${d}`)
  );
  if (missing.length > 0) {
    return yield* new TaskGenerationError({
      message: `unknown deps: ${missing.join(", ")}`,
    });
  }

  const visited = new Set<string>();
  const findCycle = (
    id: string,
    stack: readonly string[]
  ): string | undefined => {
    if (visited.has(id)) {
      return;
    }
    const path = [...stack, id];
    if (stack.includes(id)) {
      return `cycle: ${path.join(" > ")}`;
    }
    for (const dependency of dependencies.get(id) ?? []) {
      const cycle = findCycle(dependency, path);
      if (cycle !== undefined) {
        return cycle;
      }
    }
    visited.add(id);
  };
  for (const task of T) {
    const cycle = findCycle(task.id, []);
    if (cycle !== undefined) {
      return yield* new TaskGenerationError({ message: cycle });
    }
  }
  return dependencies;
});

const renderTasks = () => JSON.stringify(T, null, 1);
const WAVES = [
  "Wave 0 — Spine",
  "Wave 1 — Design system",
  "Wave 2 — Domain schemas and clients",
  "Wave 3 — Console feeds and contracts",
  "Wave 4 — Console pages",
  "Wave 5 — Ports",
  "Wave 6 — Cross-cutting quality",
  "Wave 7 — Independent review and design hill-climb",
  "Wave 8 — Delivery",
];
let md = "";
for (const [i, w] of WAVES.entries()) {
  const rows = T.filter((x) => x.wave === i);
  md += `\n## ${w} (${rows.length})\n\n| ID | Who | Task | Owns | After | Done when |\n| --- | --- | --- | --- | --- | --- |\n`;
  for (const x of rows) {
    md += `| ${x.id} | ${x.tier} | ${x.title} | \`${x.owns.split(" ").join("` `")}\` | ${x.deps.join(" ") || "—"} | ${x.done} |\n`;
  }
}
const by = (k: "tier" | "wave") => {
  const counts: Record<string, number> = {};
  for (const x of T) {
    counts[x[k]] = (counts[x[k]] || 0) + 1;
  }
  return counts;
};
const seen = new Map<string, string>();
const clashes: string[] = [];
for (const x of T) {
  for (const p of x.owns.split(" ")) {
    if (p.startsWith("(")) {
      continue;
    }
    if (seen.has(p)) {
      clashes.push(`${p}: ${seen.get(p)} ${x.id}`);
    } else {
      seen.set(p, x.id);
    }
  }
}
const summarize = (dependencies: ReadonlyMap<string, readonly string[]>) => {
  const closure = (id: string): string[] =>
    (dependencies.get(id) ?? []).flatMap((d) => [d, ...closure(d)]);
  const preGate = T.filter(
    (x) => x.tier === "worker" && !closure(x.id).includes("SP-29")
  );
  const early = T.filter(
    (x) =>
      x.tier === "worker" &&
      closure(x.id)
        .filter((d) => d.startsWith("SP-"))
        .every((d) => ["SP-01", "SP-03", "SP-04"].includes(d))
  );
  const spineNeeded = [
    ...new Set(
      preGate.flatMap((x) => closure(x.id)).filter((d) => d.startsWith("SP-"))
    ),
  ].toSorted();
  return {
    early: early.length,
    preGate: preGate.length,
    spineNeeded,
    stats: JSON.stringify(
      {
        clashes,
        early: early.map((x) => x.id),
        preGate: preGate.map((x) => x.id),
        spineNeeded,
        tier: by("tier"),
        total: T.length,
        wave: by("wave"),
      },
      null,
      1
    ),
  };
};

const generate = Effect.gen(function* generateTasks() {
  const dependencies = yield* validateTasks;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const tasks = path.join(HERE, "tasks.json");
  yield* fs.writeFileString(tasks, renderTasks());
  // The repo's format gate checks this file, so the generator formats its
  // own output — a regenerated task list can never fail CI on shape.
  const code = yield* spawner.exitCode(
    ChildProcess.make("npx", ["oxfmt", tasks], {
      stderr: "ignore",
      stdout: "ignore",
    })
  );
  if (code !== 0) {
    return yield* new TaskGenerationError({
      message: `oxfmt exited with code ${code}: ${tasks}`,
    });
  }

  // Scratch outputs for a human diffing the generated tables; ignored,
  // never committed.
  const generated = path.join(HERE, ".generated");
  yield* fs.makeDirectory(generated, { recursive: true });
  yield* fs.writeFileString(path.join(generated, "tasks-body.md"), md);
  const { early, preGate, spineNeeded, stats } = summarize(dependencies);
  yield* fs.writeFileString(path.join(generated, "stats.json"), stats);
  yield* Console.log(
    T.length,
    by("tier"),
    "clashes",
    clashes,
    "preGate",
    preGate,
    "early",
    early,
    "needs",
    spineNeeded.join(" ")
  );
});

NodeRuntime.runMain(generate.pipe(Effect.provide(NodeServices.layer)));

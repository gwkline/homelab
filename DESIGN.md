# Homelab Console design guide

The owner wants to run software without learning how Kubernetes represents it. Start each screen with a question they would ask. Make the answer easy to scan, show what needs attention, and offer one useful next step. Keep inspection read-only; actions for explicitly authorized operators require confirmation and record an audit entry.

## Decide what earns space

1. **At a glance** show identity, the observed outcome and any exception. Let healthy rows recede. A person scanning twenty rows should spot the one that needs attention.
2. **On inspection** explain the outcome with counts, relationships and time. Link to the closest evidence. Preserve filters, scroll position and selection when the user returns.
3. **In diagnostics** keep exact identifiers, raw reasons, conditions, selectors and authorized logs available for debugging. Keep the existing access, redaction and retention limits. A disclosure is never a security boundary.

Use these names for new copy. Parentheses identify existing navigation or resource terms. Preserve deep links and support familiar technical search terms.

| Destination | Owner's question | Show first | On inspection | Keep off the main surface |
| --- | --- | --- | --- | --- |
| Overview | What needs my attention? | Ready counts, usage trends, exceptions and coverage | Affected app, machine or run | Repeated totals and raw conditions |
| Apps | Which apps are ready? | Name, ready instances, rollout exceptions | Versions, progress and affected instances | Controller kind, UID and revision hashes |
| Automations (Jobs) | Did it run successfully? | Schedule name, last outcome and time | Run history, duration and related activity | Cron syntax and ownership references |
| Activity (Events) | What changed? | Time, object and plain-language event | Repetitions, original message and related resource | Repeated feed explanations and object UIDs |
| Issues | What can I investigate now? | Current symptoms and affected resources | Reason, logs and related activity | Restart totals as a standalone alarm |
| Machines | Which computer needs attention? | Name, availability, CPU and memory | Resource history, hosted pods and capacity | Kernel and agent versions |
| Network (Networking) | Where does this address lead? | Host, path, destination and unresolved routes | Ports, internal services and matching pods | Selectors and internal IP lists |
| Storage | Where am I running out of space? | Scope, free space and growth | Separate host, directory and volume histories | Combined host and claim totals that double count bytes |
| Knowledge | Where is this documented? | Search, excerpts and cited sources | Retrieval settings and source context | Ranking scores and indexing internals |
| Advanced → Pods | Which instance is struggling? | Name, readiness and current symptoms | Containers, logs and machine | QoS class, UID and label dumps |
| Advanced → Namespaces | What runs in this group? | Name, readiness and service counts | Scoped pod and service links | Repeated policy keys |
| Design gallery | Which pattern fits this task? | Named compositions and examples | States and keyboard behavior | Production data |
| Missing route | How do I get back? | A short explanation and Overview link | Search or previous page | Raw request parameters |

## Write only what the evidence supports

Use plain English first. Keep the original reason beside the evidence in diagnostics. For unfamiliar codes, say what was observed and display the exact code without guessing a cause. Never turn missing counts into zero.

| Evidence | Suggested copy | Interpretation |
| --- | --- | --- |
| Pending, no assigned machine | Waiting for a machine | A machine assignment alone does not prove startup. For other pending states use “Waiting to start”. |
| CrashLoopBackOff | Keeps restarting after exiting | Show the last exit reason when known. A historical restart count alone does not establish a current failure. |
| ErrImagePull or ImagePullBackOff | Can’t download the application image | Show retry status when reported. Avoid guessing at credentials or network faults. |
| Desired and running counts both zero | Scaled to zero | Treat as neutral. If instances remain, report the observed count and target separately. |
| Ready count missing | Readiness unknown | Show known counts with their own labels. |
| Watch reconnecting with a previous snapshot | Updates paused · Last known at 10:42 | Name the affected feed. Use its actual last observation time when available. Without a snapshot, say “Waiting for updates”. |
| Permission denied | No access to pod data | Preserve other available sections. Clearly identify any retained data as old. |
| Successful, complete, empty response | No issues detected in observed pods | With filters active, say “No matching issues” and offer to clear filters. |

Readiness describes what the platform reports. A running process can be unready. A configured route or matching selector does not establish reachability. A successful latest run says nothing about earlier runs. Scope every health statement to the sources that actually responded.

### Examples from the fixture baseline

- [Healthy instance](docs/screens/console/baseline/light-1280-standalone.png) — **builder-7 · 1 of 1 containers ready**. Put its owner identity and restart history in inspection. Avoid a green banner for a routine success.
- [Failing group](docs/screens/console/baseline/dark-390-failing.png) — **crashy · 1 of 3 containers ready**. Both pods report Running. Lead with the shortfall and link to the [affected pod](docs/screens/console/baseline/dark-390-pods.png) for the restart reason.
- [Stale observation](docs/screens/console/baseline/dark-390-disconnected.png) — **Pod updates paused · 29 issues at last check**. The machine feed can still be live. Keep that status scoped to machines.

## Compose the page

See the [Overview, Apps and Issues review](docs/screens/console/overview/README.md) for examples of choosing between a dashboard, a collection and a list with an inspector.

Use [shared components](packages/design/src) and [tokens](packages/design/src/tokens.css). Start with the closest gallery example. Extend a shared pattern when the same need occurs twice. Keep domain-specific drawings and explanations with their feature.

| Composition | Use when | Layout |
| --- | --- | --- |
| Dashboard | Checking several signals | Fixed-size summaries and trends first, then exceptions and other lists that grow with live updates |
| Collection | Comparing like resources | Header, compact toolbar, aligned rows and a result count |
| List and inspector | Investigating a queue | Keep the selected item visible beside evidence. On phones open one view at a time with a clear return action. |
| Explorer | Tracing a relationship or searching | Give the search or map the most space. Reveal source details on selection. |
| Resource detail | Understanding one item | Back link, identity, current state, supporting history and collapsed diagnostics |

- **Hierarchy.** Use one primary heading with the resource name and nearby actions. Put a degraded feed message above the affected content. Skip subtitles that repeat the title.
- **Density.** Use the sans face at `--text-xl` for page titles, `--text-lg` for sections, `--text-md` for prose and `--text-sm` for compact rows. Reserve mono for literal values and logs. Align comparable numbers with tabular figures.
- **Spacing.** Use `--s1` to pair a label and value, `--s2` between related controls, `--s4` inside a group and `--s6` between sections. Prefer spacing to nested panels. Constrain reading width while letting comparison columns use available space.
- **Color.** Use normal foreground for routine values, muted text for context, accent for interaction, warning for attention and danger for confirmed failures. Pair status color with words. Reserve success color for meaningful confirmation.
- **Filters.** Put collection search and Filters together above results. Keep active filters editable and removable immediately below. Separate sort and display choices. Preserve existing URL scope and saved views. Never serialize log searches or Knowledge queries into URLs.
- **Graphics.** Choose one visual that answers the page question. Use aligned bars for capacity, segments for readiness, a time series for history or a path for routing. Label units, time window, missing samples and a text equivalent. Skip decoration when the answer is a sentence or an empty state.
- **Narrow screens.** Keep name, state and next action together. Move secondary fields into inspection before labels split mid-word. Allow long identifiers to wrap or be copied in full. Keep horizontal scrolling local to keyboard-accessible regions.

## Keep the component choices consistent

Start with the live **Page layouts** section of the design gallery. Open `/gallery` under `npm --prefix apps/console run dev:web`; production builds leave it out unless `VITE_CONSOLE_GALLERY=true`. Try searching the sample Apps collection, clearing a filter and opening the Issues inspector by keyboard. Match the closest composition and reuse its controls.

| Need | Default | Specialized case |
| --- | --- | --- |
| Page title | `PageLayout` or `PageHeader` | Within a page use a correctly nested section heading. |
| Input | `TextField`, `Checkbox`, `Select` or `CollectionToolbar` | A controlled native selector or search needs an accessible name, value and change or input handler. Label filter fields and keep their state bound to the model. |
| Action | `Button` or `IconButton` | A native button with custom content needs an explicit type and the shared button, size and variant classes. A stateful toggle may instead expose pressed or expanded state with a click handler. |
| Rows | `DataTable` with `NarrowDataTable` | A specialized measurement grid needs a named region, readable narrow layout and keyboard access. |
| State | `Status` or `StatusBadge` | Keep live announcements in a status region. Use labelled charts for quantitative comparisons. |
| Style | Tokens in the design package | Use measured percentages for chart geometry. Put new color literals in the token file. |

`npm run lint` and `./scripts/verify.sh` run the same [Console checks](scripts/ci/console-patterns.ts) and [fixtures](scripts/ts-slop-fixtures). They check the Console's TypeScript HTML builders, literal status classes, color values and pixel units. They cannot judge whether a label is helpful or a layout works on a phone.

When a shared primitive cannot express a specialized interaction, document the specific reason immediately above that element using its rule name. For example, `// ui-button: The keyboard shortcut and search icon share this command palette trigger.` The comment covers only the matching rule on the next line. Keep other checks active. Extend the shared component for a recurring need.

## Review before shipping

Compare with the [fixture index](docs/screens/console/baseline/README.md) at 390 and 1280 pixels in both themes. Capture changes into a separate directory so the original evidence stays intact. Check long names, loading, healthy, failure, no matches, stale and denied states where applicable. Tab through controls, open and dismiss detail, verify focus returns, and confirm the page works without hover, color or motion. Include the relevant comparisons and any remaining gaps in the PR.

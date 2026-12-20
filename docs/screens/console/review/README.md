# Console review

[Final review #625](https://github.com/gwkline/homelab/issues/625) covers the 29 [baseline scenarios](../baseline/README.md) across 18 registered routes. Each comparison shows the first 800 pixels of the full-page captures in light and dark. The 390 and 1280 columns pair the baseline with the revised page. The 320 and 1920 columns extend coverage to smaller phones and wider displays.

The harness checks the theme, a single main heading, document and main content width, and axe findings before expanding the page for capture. It uses reduced motion and synthetic data in Chromium. A passing scan covers the rendered state only. Local scroll regions for logs, charts and wide grids remain available.

## Route results

| Comparison | Reviewed behavior |
| --- | --- |
| [Overview](overview.webp) | Failures and uncertain readings appear before capacity. A failed run links to its job. |
| [Apps](apps.webp) | Readiness and outcome stay beside the app name on a phone. Search persists on return. |
| [Deployment](deployment.webp) | An update in progress is distinct from a failed rollout. |
| [Revision](revision.webp) | The owner link and unknown readiness remain visible together. |
| [Failing group](failing.webp) | One of three containers is ready. The instance links to restart diagnostics. |
| [Standalone](standalone.webp) | A single ready container has a quiet summary with details available. |
| [Network](network.webp) | A configured address leads to a named service. The map describes configuration without claiming reachability. |
| [Service](service.webp) | Incoming paths, declared ports and matching instances share the same namespace scope. |
| [Automations](jobs.webp) | Schedules and standalone runs are separate. Each row carries its outcome. |
| [Schedule](schedule.webp) | Run history stays with its schedule and owner identity. |
| [Failed job](job.webp) | Failure and observed time are visible before technical details. |
| [Issues](issues.webp) | Reasons narrow the queue. The selected issue has its own evidence and return action. |
| [Updates paused](disconnected.webp) | The retained issue count and timestamp are labelled separately from the live machine feed. |
| [Activity](events.webp) | The time strip separates warnings and supports selection. Raw event messages remain outside this review pending [#636](https://github.com/gwkline/homelab/issues/636). |
| [Machines](machines.webp) | The readiness count and observed CPU and memory coverage stay visible above the list. |
| [Machine](machine.webp) | History uses a common time range. Hardware and conditions remain available. |
| [Storage](storage.webp) | Compare volume usage in the treemap, then check the fullest volume on each machine. Host folder measurements stay separate because they can include the same data. |
| [Volume](volume.webp) | A selected volume opens its six-hour history above the list. |
| [Host](host.webp) | The 99% used filesystem shows free space and incomplete coverage separately. |
| [Directory](directory.webp) | A worktree deep link opens host details and its size history. Narrow tables scroll locally. |
| [Pods](pods.webp) | The list distinguishes running from ready and retains scoped links. |
| [Pod](pod.webp) | Container readiness, restart evidence and warnings are grouped for inspection. |
| [Logs](logs.webp) | Logs open on demand with source, tail and follow controls. |
| [Namespaces](namespaces.webp) | Pod readiness and service counts replace long policy labels in the list. |
| [Namespace](namespace.webp) | The detail links to scoped pods and services. Labels stay collapsed. |
| [Knowledge](knowledge.webp) | Search takes priority over retrieval settings. |
| [Search results](results.webp) | Answer passages and citations share a reading column. The query stays out of the address. |
| [Gallery](gallery.webp) | Theme samples stack when space is tight. The page fits at 320 and 390 pixels. |
| [Missing address](missing.webp) | Search and Overview are available as recovery actions. |

## Keyboard paths

At 390 and 1280 pixels, the [journey tests](../../../../apps/console/e2e/overview/journeys.spec.ts) activate links with Enter and verify that browser Back restores focus to the originating link. They cover Overview to a failed run, filtered Apps to a failing group and on to pod diagnostics, and Network to a service. If an item disappears, the shell stops looking after three seconds or on the next keyboard or pointer action.

## Reproduce

Run from the repository root with the locked dependencies and Playwright Chromium installed. Use a temporary directory for the full PNGs. Run the commands sequentially because the browser suite rebuilds the web bundle.

```sh
CONSOLE_SHOTS_REVIEW=true CONSOLE_SHOTS_DIR="$(mktemp -d)" npm --prefix apps/console run shots
npx playwright test -c apps/console/e2e/overview/playwright.config.ts --workers=4
```

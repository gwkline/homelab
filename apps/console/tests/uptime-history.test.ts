import { it } from "@effect/vitest";
import type { UptimeService } from "@homelab/api/uptime";
import { Effect, Schema } from "effect";
import { Html, HtmlServer } from "effect/ui/html";
import { expect } from "vitest";

import { ServiceHistory } from "../web/src/uptime/service-history.ts";
import { Message } from "../web/src/uptime/uptime-message.ts";

const proxy = (namespace: string, name: string): UptimeService => ({
  checks: [],
  currentStatus: "outage",
  days: [],
  downtimeMinutes: null,
  errorBudgetRemainingPercent: null,
  id: `${namespace}/StatefulSet/${name}`,
  kind: "StatefulSet",
  lastObservedAt: null,
  membership: "current",
  name,
  namespace,
  sloTargetPercent: 99.9,
  uptimePercent: null,
});

const RowProbe = Html.component({
  message: Message,
  model: Schema.Null,
  name: "UptimeRowProbe",
  props: Schema.Struct({}),
}).make({
  init: () => null,
  update: ($) => $,
  view: (h) =>
    h.ul.children(
      ServiceHistory(
        h,
        proxy("tailscale", "ts-work-t3code-0-qdh72"),
        null,
        null
      ),
      ServiceHistory(h, proxy("agents", "ts-console-b3xyz"), null, null)
    ),
});

it.effect("distinguishes collapsed proxy headings and details controls", () =>
  Effect.gen(function* () {
    const { html } = yield* HtmlServer.renderToHtml(
      RowProbe,
      {},
      { static: true }
    );
    for (const id of [
      "tailscale/ts-work-t3code-0-qdh72",
      "agents/ts-console-b3xyz",
    ]) {
      const label = `Tailscale Proxy · ${id}`;
      expect(html).toContain(`<h3 class="uptime-name">${label}</h3>`);
      expect(html).toContain(`aria-label="${label} details"`);
    }
  })
);

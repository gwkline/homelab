import type { ServicesWatch } from "@homelab/api/services";
import { PageHeader } from "@homelab/design/PageHeader";
import { PageLayout } from "@homelab/design/PageLayout";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { ServiceInboundRoutes } from "./service-inbound-routes.ts";
import {
  addressText,
  declaredPorts,
  freshness,
  missingServiceText,
  podReadinessText,
  serviceMissingRole,
  selectorMatchMessage,
  selectorText,
  serviceNeedsRetry,
} from "./services-format.ts";
import { ServicesPageDef } from "./services-page-def.ts";

const Page = ServicesPageDef;

export const ServiceDetail = Page.fragment(
  (
    h,
    watch: ServicesWatch | null,
    state: string,
    namespace: string,
    name: string
  ) => {
    const entry = watch?.services.find(
      ({ service }) => service.namespace === namespace && service.name === name
    );
    if (entry === undefined) {
      return h.section.class("page services-page").children(
        PageHeader(h, {
          breadcrumbs: [
            { label: "Infrastructure" },
            { href: "/services", label: "Network" },
            { label: namespace },
          ],
          title: name,
        }),
        h.p.attrs({ role: serviceMissingRole(watch, state) }).children(
          missingServiceText(watch, state),
          serviceNeedsRetry(watch, state)
            ? h.a
                .attrs({
                  href: globalThis.location.href,
                })
                .children("Retry")
            : null
        )
      );
    }
    const { service, pods } = entry;
    const matchMessage = selectorMatchMessage(
      service,
      pods,
      watch?.podsStatus ?? "reconnecting"
    );
    const stale = state === "down" || watch?.servicesStatus !== "live";
    const fact = (label: string, value: string) =>
      h.div.children(h.dt.children(label), h.dd.children(value));
    return PageLayout(h, {
      body: h.div.class("service-detail").children(
        ServiceInboundRoutes(h, watch, service),
        h.section.class("service-matches").children(
          h.h2.children("Matching instances"),
          h.p.children(
            "These instances match the service selector. A match doesn’t confirm connectivity."
          ),
          matchMessage === null
            ? h.ul.children(
                pods.map((pod) =>
                  h.li.key(`${pod.namespace}/${pod.name}`).children(
                    h.a
                      .attrs({
                        href: AppRoute.Pod.href({
                          params: {
                            name: pod.name,
                            namespace: pod.namespace,
                          },
                        }),
                      })
                      .children(`${pod.namespace}/${pod.name}`),
                    ` · ${pod.phase} · ${podReadinessText(pod)}`
                  )
                )
              )
            : h.p.attrs({ role: "status" }).children(matchMessage)
        ),
        h.section.children(
          h.h2.children("Service details"),
          h.dl
            .class("service-facts")
            .children(
              fact("Addresses", addressText(service)),
              fact("Declared ports", declaredPorts(service)),
              fact("Selector", selectorText(service)),
              service.externalIps.length
                ? fact("External IPs", service.externalIps.join(", "))
                : null,
              fact("Type", service.type),
              fact("Namespace", service.namespace),
              fact("Created", localTimestamp(service.created))
            )
        )
      ),
      breadcrumbs: [
        { label: "Infrastructure" },
        { href: "/services", label: "Network" },
        { label: service.namespace },
      ],
      layout: "detail",
      notice: stale
        ? h.p
            .attrs({ role: "status" })
            .children(
              freshness(watch?.servicesStatus ?? "reconnecting"),
              " · Last update ",
              localTimestamp(watch?.lastUpdatedAt),
              " · ",
              h.a.attrs({ href: globalThis.location.href }).children("Retry")
            )
        : null,
      title: service.name,
    });
  }
);

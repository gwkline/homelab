import type { ServicesWatch } from "@homelab/api/services";
import { PageHeader } from "@homelab/design/PageHeader";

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
    return h.section.class("page services-page service-detail").children(
      PageHeader(h, {
        breadcrumbs: [
          { label: "Infrastructure" },
          { href: "/services", label: "Network" },
          { label: service.namespace },
        ],
        title: service.name,
      }),
      h.p
        .class("services-freshness")
        .attrs({ role: "status" })
        .children(
          `${freshness(watch?.servicesStatus ?? "reconnecting")}${state === "down" ? " · showing last observed data" : ""} · last update ${localTimestamp(watch?.lastUpdatedAt)}`
        ),
      state === "down" || watch?.servicesStatus !== "live"
        ? h.a
            .attrs({
              href: globalThis.location.href,
            })
            .children("Retry")
        : null,
      h.div
        .class("service-facts")
        .children(
          h.section
            .class("panel")
            .children(
              h.h2.children("Service"),
              h.dl.children(
                h.div.children(
                  h.dt.children("Namespace"),
                  h.dd.children(service.namespace)
                ),
                h.div.children(
                  h.dt.children("Type"),
                  h.dd.children(service.type)
                ),
                h.div.children(
                  h.dt.children("Addresses"),
                  h.dd.children(addressText(service))
                ),
                service.externalIps.length === 0
                  ? null
                  : h.div.children(
                      h.dt.children("External IPs"),
                      h.dd.children(service.externalIps.join(", "))
                    ),
                h.div.children(
                  h.dt.children("Created"),
                  h.dd.children(localTimestamp(service.created))
                )
              )
            ),
          h.section
            .class("panel")
            .children(
              h.h2.children("Declared ports"),
              h.p.children(declaredPorts(service)),
              h.h2.children("Selector"),
              h.p.children(selectorText(service))
            )
        ),
      h.section.class("panel service-matches").children(
        h.h2.children("Selector-matched pods"),
        h.p.children(
          "These observed pods match the declared selector in this namespace. They are not endpoint or reachability evidence."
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
      ServiceInboundRoutes(h, watch, service)
    );
  }
);

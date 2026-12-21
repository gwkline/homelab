import { PageHeader } from "@homelab/design/PageHeader";
import { Layer } from "effect";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "./queries.ts";
import { ServiceDetail } from "./service-detail.ts";
import { ServicesClientLive } from "./services-client.ts";
import { initialReadText } from "./services-format.ts";
import { ServiceList } from "./services-list.ts";
import { ServicesPageDef } from "./services-page-def.ts";

import "./services.css";

const Page = ServicesPageDef;

const ServicesPage = Page.make({
  init: () => ({}),
  update: {
    SearchChanged: ($, change) => {
      const { route } = $.props;
      if (route._tag !== "Services") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          "selected" in change || "sort" in change
            ? change
            : { ...change, selected: undefined },
          "review" in change ? { history: "push" } : {}
        ).pipe(Command.asNoop)
      );
    },
  },
  view: (h) => {
    const { route } = h.props;
    const reading = readStream(h.queries.services);
    const watch =
      reading.state === "down" && reading.data
        ? {
            ...reading.data,
            ingressesStatus: "reconnecting" as const,
            podsStatus: "reconnecting" as const,
            servicesStatus: "reconnecting" as const,
          }
        : reading.data;
    if (route._tag === "Service") {
      return ServiceDetail(
        h,
        watch,
        reading.state,
        route.params.namespace,
        route.params.name
      );
    }
    if (watch === null) {
      return h.section.class("page services-page").children(
        PageHeader(h, { title: "Network" }),
        h.children.savedViews(),
        h.p
          .attrs({
            role: reading.state === "denied" ? "alert" : "status",
          })
          .children(initialReadText(reading.state)),
        reading.state === "denied" || reading.state === "down"
          ? h.a.attrs({ href: globalThis.location.href }).children("Retry")
          : null
      );
    }
    return ServiceList(h, watch, route, reading.state);
  },
});

export const ServicesPageLive = ServicesPage.pipe(
  Component.provide(WatchServices.layer.pipe(Layer.provide(ServicesClientLive)))
);

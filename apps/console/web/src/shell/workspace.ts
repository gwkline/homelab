import { SkipLink } from "@homelab/design/Accessibility";
import { Icon } from "@homelab/design/Icon";
import { Command, Component, Router } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import { AppMessage } from "../app-message.ts";
import { AppRoute } from "../registry/routes.ts";
import { afterScheduledFocus } from "./route-helpers.ts";
import { SearchTrigger } from "./search-trigger.ts";
import {
  focusMobileMenuClose,
  focusMobileMenuToggle,
  MobileMenuToggle,
} from "./sidebar.ts";

type Message = typeof AppMessage.Type;

export const closeMobileMenu = afterScheduledFocus(
  focusMobileMenuToggle,
  AppMessage.CloseMobileMenu
);
export const sidebarNavigate = (href: string) =>
  href === AppRoute.Ask.href()
    ? afterScheduledFocus(focusMobileMenuToggle, AppMessage.ChatOpened)()
    : closeMobileMenu();

export const openChatWorkspace = {
  chatOpen: true,
  chatTab: "chat",
  mobileMenuOpen: false,
  narrowChat: true,
  paletteOpen: false,
} as const;

export const pickPaletteRoute = (route: AppRoute) =>
  Router.push(AppRoute, route).pipe(
    Command.map((outcome) =>
      route._tag === "Ask" && outcome === "navigated"
        ? AppMessage.ChatOpened()
        : Component.noop
    )
  );
const openMobileMenu = afterScheduledFocus(
  focusMobileMenuClose,
  AppMessage.ToggleMobileMenu
);

export const WorkspaceHeader = <R>(
  h: Html.H<Message>,
  model: {
    readonly chatOpen: boolean;
    readonly mobileMenuOpen: boolean;
    readonly narrowChat: boolean;
  },
  openPalette: () => Message,
  statusbar: Input<Message, R>
) =>
  h.div.class("console-header").children(
    MobileMenuToggle(h, {
      expanded: model.mobileMenuOpen,
      onClose: closeMobileMenu,
      onOpen: openMobileMenu,
    }),
    h.button
      .class(
        "button",
        "button-secondary",
        "button-sm",
        "workspace-toggle",
        "workspace-toggle-wide"
      )
      .attrs({
        "aria-controls": "workspace-chat",
        "aria-expanded": model.chatOpen ? "true" : "false",
        "aria-label": model.chatOpen ? "Hide chat" : "Show chat",
        type: "button",
      })
      .on("click", () => AppMessage.ToggleChat())
      .children(Icon(h, { name: "messageSquare" }), "Chat"),
    h.button
      .class(
        "button",
        "button-secondary",
        "button-sm",
        "workspace-toggle",
        "workspace-toggle-narrow"
      )
      .attrs({
        "aria-controls": "workspace-chat main",
        "aria-label": model.narrowChat ? "Show Console panel" : "Show chat",
        type: "button",
      })
      .on("click", () => AppMessage.ToggleWorkspace())
      .children(
        Icon(h, {
          name: model.narrowChat ? "layoutDashboard" : "messageSquare",
        }),
        h.span
          .class("workspace-toggle-label")
          .children(model.narrowChat ? "Panel" : "Chat")
      ),
    SearchTrigger(h, openPalette),
    statusbar
  );

export const workspaceClasses = (model: {
  readonly chatOpen: boolean;
  readonly narrowChat: boolean;
}) =>
  [
    !model.chatOpen && "workspace-chat-collapsed",
    model.narrowChat && "workspace-narrow-chat",
  ] as const;

export const WorkspaceSkipLinks = <M>(
  h: Html.H<M>,
  model: Parameters<typeof workspaceClasses>[0]
) =>
  h.div
    .class("workspace-skip", ...workspaceClasses(model))
    .children(
      SkipLink(h, { label: "Skip to chat", target: "#workspace-chat" }).attr(
        "rel",
        "external"
      ),
      SkipLink(h).attr("rel", "external")
    );

export const ChatWorkspace = (
  h: Html.H<Message>,
  {
    chat,
    models,
    showModels,
  }: {
    readonly chat: Input<Message>;
    readonly models: Input<Message>;
    readonly showModels: boolean;
  }
) =>
  h.section
    .attrs({
      "aria-label": "Chat workspace",
      id: "workspace-chat",
      tabindex: "0",
    })
    .class("workspace-chat")
    .children(
      h.div
        .attrs({ "aria-label": "Chat views", role: "group" })
        .class("workspace-links")
        .children(
          h.button
            .attrs({
              "aria-pressed": showModels ? "false" : "true",
              type: "button",
            })
            .on("click", AppMessage.ChatTabSelected({ tab: "chat" }))
            .children("Chat"),
          h.button
            .attrs({
              "aria-pressed": showModels ? "true" : "false",
              type: "button",
            })
            .on("click", AppMessage.ChatTabSelected({ tab: "models" }))
            .children("Models")
        ),
      h.div.attrs({ hidden: showModels ? "" : undefined }).children(chat),
      models
    );

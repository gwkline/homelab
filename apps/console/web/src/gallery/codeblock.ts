// The CodeBlock gallery entry: a YAML document rendered with its line
// numbers and copy, and a plain command whose line runs past the block so
// the horizontal scroll is visible. The shell's theme switch flips both
// specimens; nothing here parses, because the caller owns the string.
import { CodeBlock, YamlViewer } from "@homelab/design/CodeBlock";
import type { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

const manifest = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: console
  namespace: homelab
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: console
          image: ghcr.io/gwkline/homelab/console:latest
          args:
            - --listen
            - "0.0.0.0:8080"
`;

const longCommand = `kubectl get pods --namespace homelab --selector app.kubernetes.io/name=console,app.kubernetes.io/component=web --output=wide --sort-by=.metadata.creationTimestamp`;

export const CodeBlockGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "CodeBlock" })
    .class("panel")
    .children(
      GalleryHeading(h, "CodeBlock"),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The caption names the listing and its copy control; whitespace is the document, and a long line scrolls instead of wrapping."
          ),
        YamlViewer(h, {
          label: "deploy.yaml",
          lineNumbers: true,
          value: manifest,
        }),
        CodeBlock(h, {
          label: "container command",
          value: longCommand,
        })
      )
    );

// The CodeBlock gallery entry: a YAML document rendered with its line
// numbers and copy, and a plain command whose line runs past the block so
// the horizontal scroll is visible. The shell's theme switch flips both
// specimens; nothing here parses, because the caller owns the string.
import { CodeBlock, YamlViewer } from "@homelab/design/CodeBlock";
import type { Html } from "effect/ui/html";

const manifest = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: panel
  namespace: homelab
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: panel
          image: ghcr.io/gwkline/homelab/panel:latest
          args:
            - --listen
            - "0.0.0.0:8080"
`;

const longCommand = `kubectl get pods --namespace homelab --selector app.kubernetes.io/name=panel,app.kubernetes.io/component=web --output=wide --sort-by=.metadata.creationTimestamp`;

export const CodeBlockGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "CodeBlock" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("CodeBlock")),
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

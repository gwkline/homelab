// A CodeBlock is a labelled listing: the caption names the region and the
// copy control at once, and the body is a preformatted region because
// indentation and blank lines are the document, not decoration. The YAML
// viewer composes the same frame with line-aware spans; numbers are the
// caller's choice and stay presentation, so the copied value is never the
// numbered rendering. Neither view parses or serialises: the caller hands
// over a string that is already the document.
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import { CopyButton } from "../copybutton/index.ts";

export interface CodeBlockOptions {
  readonly label: string;
  readonly value: string;
}

interface BlockOptions<M> extends CodeBlockOptions {
  readonly body: Input<M>;
}

const Block = <M>(h: Html.H<M>, options: BlockOptions<M>) =>
  h.figure
    .attrs({ "aria-label": options.label })
    .class("codeblock")
    .children(
      h.figcaption.class("codeblock-header").children(
        h.span.class("codeblock-label").children(options.label),
        CopyButton(h, {
          key: "copy",
          props: { label: options.label, value: options.value },
        })
      ),
      options.body
    );

export const CodeBlock = <M>(h: Html.H<M>, options: CodeBlockOptions) =>
  Block(h, {
    ...options,
    // A horizontally scrollable region belongs to the keyboard too:
    // axe refuses the pre without focus access, and rightly.
    body: h.pre
      .attrs({ tabindex: "0" })
      .class("codeblock-pre")
      .children(h.code.class("codeblock-code").children(options.value)),
  });

export interface YamlViewerOptions extends CodeBlockOptions {
  readonly lineNumbers?: boolean | undefined;
}

// One span per source line, with the newline between them as text, so the
// rendering reads back as the same string while each line stays addressable.
const Lines = <M>(
  h: Html.H<M>,
  value: string,
  lineNumbers: boolean
): readonly Input<M>[] => {
  const lines = value.split("\n");
  return lines.map((line, index) =>
    h.span.class("yaml-line").children(
      lineNumbers
        ? h.span
            .attrs({ "aria-hidden": "true", "data-line-number": "true" })
            .class("yaml-line-number")
            .children(String(index + 1))
        : null,
      h.span.class("yaml-line-text").children(line),
      index === lines.length - 1 ? null : "\n"
    )
  );
};

export const YamlViewer = <M>(h: Html.H<M>, options: YamlViewerOptions) =>
  Block(h, {
    ...options,
    body: h.pre
      .attrs({ tabindex: "0" })
      .class("codeblock-pre", "yaml-pre")
      .children(
        h.code
          .class("codeblock-code", "yaml-code")
          .children(...Lines(h, options.value, options.lineNumbers === true))
      ),
  });

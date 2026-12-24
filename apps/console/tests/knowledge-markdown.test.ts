import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html, HtmlServer } from "effect/ui/html";
import { describe, expect } from "vitest";

import { renderMarkdown } from "../web/src/knowledge/markdown.ts";

const MarkdownProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "MarkdownProbe",
  props: Schema.Struct({ text: Schema.String }),
}).make({
  init: () => null,
  update: ($) => $,
  view: (h) => h.div.children(renderMarkdown(h, h.props.text)),
});

const htmlOf = (text: string) =>
  HtmlServer.renderToHtml(MarkdownProbe, { text }, { static: true }).pipe(
    Effect.map(({ html }) => html)
  );

describe("Knowledge Markdown", () => {
  it.effect("renders block and inline formatting as HTML view nodes", () =>
    Effect.gen(function* () {
      const html = yield* htmlOf(
        [
          "# Runbook",
          "Read **this** *first* and run `status` or [see docs](https://example.com/docs).",
          "",
          "- One",
          "* Two",
          "",
          "2. Next",
          "3. Last",
          "",
          "> Read-only",
          "",
          "```sh",
          "  echo **literal**",
          "```",
          "###### Deep heading",
        ].join("\n")
      );
      expect(html).toContain("<h3>Runbook</h3>");
      expect(html).toContain(
        "Read <strong>this</strong> <em>first</em> and run <code>status</code>"
      );
      expect(html).toContain('href="https://example.com/docs"');
      expect(html).toContain("<ul><li>One</li><li>Two</li></ul>");
      expect(html).toContain('<ol start="2"><li>Next</li><li>Last</li></ol>');
      expect(html).toContain("<blockquote><p>Read-only</p></blockquote>");
      expect(html).toContain("<pre><code>  echo **literal**</code></pre>");
      expect(html).toContain("<h6>Deep heading</h6>");
    })
  );

  it.effect("renders no blocks for empty or whitespace-only input", () =>
    Effect.gen(function* () {
      expect(yield* htmlOf("")).toContain("<div></div>");
      expect(yield* htmlOf(" \r\n\t")).toContain("<div></div>");
    })
  );

  it.effect(
    "keeps nested ordered and unordered lists under their parent item",
    () =>
      Effect.gen(function* () {
        const html = yield* htmlOf(
          [
            "- Parent",
            "  * Child",
            "    3. Deep",
            "    4. Next",
            "  - Sibling",
            "- Last",
            "",
            "1. Ordered",
            "    - Bullet",
            "2. Done",
          ].join("\n")
        );
        expect(html).toContain(
          '<ul><li>Parent<ul><li>Child<ol start="3"><li>Deep</li><li>Next</li></ol></li><li>Sibling</li></ul></li><li>Last</li></ul>'
        );
        expect(html).toContain(
          "<ol><li>Ordered<ul><li>Bullet</li></ul></li><li>Done</li></ol>"
        );
      })
  );

  it.effect(
    "attaches indented child lists after blank lines and stops at a paragraph",
    () =>
      Effect.gen(function* () {
        const html = yield* htmlOf(
          [
            "- Parent",
            "",
            "  + Child",
            "  ",
            "    1. Grandchild",
            "",
            "  + Next child",
            "",
            "- Next parent",
            "",
            "Outside the list.",
          ].join("\n")
        );
        expect(html).toContain(
          "<ul><li>Parent<ul><li>Child<ol><li>Grandchild</li></ol></li><li>Next child</li></ul></li><li>Next parent</li></ul><p>Outside the list.</p>"
        );
      })
  );

  it.effect(
    "closes a tilde fence only on matching tildes of sufficient length",
    () =>
      Effect.gen(function* () {
        const html = yield* htmlOf(
          [
            "Before",
            "~~~~sh",
            "  echo *literal*",
            "~~~",
            "````",
            "~~~~~",
            "After",
          ].join("\n")
        );
        expect(html).toContain(
          "<p>Before</p><pre><code>  echo *literal*\n~~~\n````</code></pre><p>After</p>"
        );
      })
  );

  it.effect(
    "leaves raw HTML and invalid links as text and keeps clipped fences literal",
    () =>
      Effect.gen(function* () {
        const input =
          "<b>literal</b> [local](./docs) [bad](file:///docs) [invalid](https://)";
        const html = yield* htmlOf(`${input}\n\n\`\`\`md\n# not a heading`);
        expect(html).toContain(
          "<p>&lt;b&gt;literal&lt;/b&gt; [local](./docs) [bad](file:///docs) [invalid](https://)</p>"
        );
        expect(html).toContain("<pre><code># not a heading</code></pre>");
      })
  );
});

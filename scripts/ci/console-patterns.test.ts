import assert from "node:assert/strict";
import { test } from "node:test";

import type { Node } from "typescript-api/ast";
import { API } from "typescript-api/sync";

import { checkConsolePattern } from "./console-patterns.ts";

const rules = (source: string): string[] => {
  using api = new API();
  using retained = api.createSourceFile("console.ts", source);
  const found: string[] = [];
  const ancestors: Node[] = [];
  const visit = (node: Node) => {
    checkConsolePattern(node, ancestors, (_node, rule) => {
      found.push(rule);
    });
    ancestors.push(node);
    node.forEachChild(visit);
    ancestors.pop();
  };
  retained.sourceFile.forEachChild(visit);
  return found;
};

test("Console patterns accept complete native control chains and unrelated nodes", () => {
  assert.deepEqual(
    rules(`
      html.input.attrs({type: "search", "aria-label": "Search", value: query}).on("input", update);
      html.button.attrs({type: "button", "aria-expanded": expanded}).on("click", toggle);
      html.button.attr("type", "button").class("button", "button-primary", "button-md");
      other.table;
    `),
    []
  );
  assert.deepEqual(rules(""), []);
});

test("Console patterns flag raw controls and states without borrowing child attributes", () => {
  assert.deepEqual(
    rules(`
      html.h1;
      html.table;
      html.button.children(html.span.attrs({type: "button", "aria-expanded": true}).on("click", toggle));
      html.select.attrs({"aria-label": "Options"});
      html.span.class("health-status-pill");
    `),
    ["ui-heading", "ui-table", "ui-button", "ui-field", "ui-status"]
  );
});
